import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.mts";
import { jobs, paymentRateLimits } from "../db/schema.mts";
import { roomLifetimeMs } from "./session.mts";
import type { MailSink, Payments } from "./payments.mts";
import type { WriteAdmission } from "./write-admission.mts";

const minute = 60_000;

function mailEnabled(payment: Payments) {
  return payment.provider.mode !== "live" || process.env.B2C_LIVE_MAIL_CONFIRM === "deliver-b2c-live";
}

export async function paymentBacklog(db: Database, payment: Payments) {
  const now = payment.clock().toISOString();
  const { rows: [counts] } = await db.execute<{ready:number, dead:number, disabled:number, overdue:number}>(sql`
    select (
      select count(*)::integer from b2c.orders a
      left join b2c.jobs b on b.order_id = a.id and b.kind = 'reconcile_payment' and b.revision = 1
      where a.payment_mode = ${payment.provider.mode} and a.price_id = ${payment.provider.priceId}
        and a.state = 'paid' and a.checkout_attempt_at is not null
        and coalesce(b.finished_at, a.paid_at) <= ${now}::timestamptz - interval '70 minutes'
        and exists (select 1 from b2c.rooms r where r.order_id = a.id
          and r.revoked_at is null and r.expires_at > ${now}::timestamptz)
    ) as overdue,
      count(*) filter (where j.attempts < 3 and
      (j.lease_until is null or j.lease_until <= ${now}::timestamptz))::integer as ready,
      count(*) filter (where j.attempts = 3 and
      (j.lease_until is null or j.lease_until <= ${now}::timestamptz))::integer as dead,
      count(*) filter (where not ${mailEnabled(payment)}::boolean and j.kind = 'recovery_mail')::integer as disabled
    from b2c.jobs j join b2c.orders o on o.id = j.order_id
    where o.payment_mode = ${payment.provider.mode} and o.price_id = ${payment.provider.priceId}
      and j.kind in ('reconcile_payment','index_payment_email','recovery_mail') and j.finished_at is null
  `);
  return counts;
}

// The attempt number fences late workers after re-lease. External sinks also dedupe by message ID.
export async function runPaymentJobs(db: Database, payment: Payments, send: MailSink, maxJobs = 25,
  writeAdmission?: WriteAdmission, deliveryReady = true) {
  async function admit() {
    const denied = await writeAdmission?.();
    if (denied) throw new Error(denied);
  }
  if (writeAdmission) await admit();
  const summary = { finished: 0, retryable: 0, exhausted: 0 };
  const now = payment.clock();
  const stamp = now.toISOString();
  await db.delete(paymentRateLimits).where(sql`${paymentRateLimits.expiresAt} < ${stamp}::timestamptz`);
  await db.execute(sql`
    insert into b2c.jobs (order_id, kind)
    select id, 'reconcile_payment' from b2c.orders o
    where payment_mode = ${payment.provider.mode} and price_id = ${payment.provider.priceId} and state = 'pending'
      and checkout_attempt_at is not null and created_at <= ${new Date(+now - 5 * minute).toISOString()}::timestamptz
    and not exists (select 1 from b2c.jobs j where j.order_id = o.id
      and j.kind = 'reconcile_payment' and j.revision = 0)
    order by created_at, id limit ${maxJobs}
    on conflict (order_id, kind, revision) do nothing
  `);
  // Revision zero owns pending settlement. Reuse one paid-order job per
  // active room and rotate its ID on renewal to fence previous workers.
  const cutoff = new Date(+now - 60 * minute).toISOString();
  await db.execute(sql`
    insert into b2c.jobs as previous (order_id, kind, revision)
    select o.id, 'reconcile_payment', 1 from b2c.orders o
    left join b2c.jobs j on j.order_id = o.id and j.kind = 'reconcile_payment' and j.revision = 1
    where o.payment_mode = ${payment.provider.mode} and o.price_id = ${payment.provider.priceId}
      and o.state = 'paid' and o.provider_tx is not null and o.checkout_attempt_at is not null
      and o.paid_at <= ${cutoff}::timestamptz
      and o.paid_at > ${new Date(+now - roomLifetimeMs).toISOString()}::timestamptz
      and exists (select 1 from b2c.rooms r where r.order_id = o.id
        and r.revoked_at is null and r.expires_at > ${stamp}::timestamptz)
      and (j.id is null or j.finished_at <= ${cutoff}::timestamptz
        or (j.attempts = 3 and j.lease_until <= ${cutoff}::timestamptz))
    order by coalesce(j.finished_at, j.lease_until, o.paid_at), o.id
    limit ${Math.min(25, maxJobs)}
    on conflict (order_id, kind, revision) do update
      set id = excluded.id, attempts = 0, lease_until = ${stamp}::timestamptz, finished_at = null
      where previous.finished_at <= ${cutoff}::timestamptz
        or (previous.attempts = 3 and previous.lease_until <= ${cutoff}::timestamptz)
  `);
  await db.execute(sql`
    update b2c.orders o set payment_review = 'refund_review_undelivered'
    where o.payment_mode = ${payment.provider.mode} and o.price_id = ${payment.provider.priceId} and o.state = 'paid' and o.payment_review is null
      and o.paid_at <= ${new Date(+now - 24 * 60 * minute).toISOString()}::timestamptz
      and exists (select 1 from b2c.rooms r where r.order_id = o.id and r.revoked_at is null
        and r.expires_at > ${stamp}::timestamptz
        and o.paid_at > ${new Date(+now - roomLifetimeMs).toISOString()}::timestamptz)
      and not exists (select 1 from b2c.rooms r
        join b2c.members m on m.room_id = r.id and m.role = 'buyer'
        join b2c.cards c on c.room_id = r.id and c.owner_member_id = m.id and c.kind = 'personal'
        where r.order_id = o.id)
  `);
  await db.execute(sql`
    update b2c.orders set payment_review = 'refund_review_unconfirmed'
    where payment_mode = ${payment.provider.mode} and price_id = ${payment.provider.priceId} and state = 'pending' and payment_review is null
      and checkout_attempt_at <= ${new Date(+now - 24 * 60 * minute).toISOString()}::timestamptz
  `);
  for (let index = 0; index < maxJobs; index++) {
    if (writeAdmission) await admit();
    const startedAt = payment.clock();
    const leaseUntil = new Date(+startedAt + 2 * minute);
    const [job] = await db.transaction(async (tx) => {
      const [next] = (await tx.execute<{id: string}>(sql`
        select j.id from b2c.jobs j join b2c.orders o on o.id = j.order_id
        where o.payment_mode = ${payment.provider.mode} and o.price_id = ${payment.provider.priceId}
          and j.kind in ('reconcile_payment', 'index_payment_email', 'recovery_mail')
          and (${deliveryReady}::boolean or j.kind = 'reconcile_payment')
          and (${mailEnabled(payment)}::boolean or j.kind <> 'recovery_mail')
          and j.finished_at is null and j.attempts < 3
          and (j.lease_until is null or j.lease_until <= ${startedAt.toISOString()}::timestamptz)
        order by coalesce(j.lease_until, o.created_at), j.id limit 1 for update of j skip locked
      `)).rows;
      if (!next) return [];
      return tx.update(jobs).set({ attempts: sql`${jobs.attempts} + 1`, leaseUntil })
        .where(eq(jobs.id, next.id)).returning();
    });
    if (!job) break;
    const fence = and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts), isNull(jobs.finishedAt));
    try {
      if (job.kind === "reconcile_payment") await payment.reconcile(job.orderId);
      else if (job.kind === "index_payment_email") await payment.indexEmail(job.orderId, mailEnabled(payment) ? send : undefined);
      else if (typeof job.payload?.id === "string") await payment.sendRecovery(job.orderId, job.payload.id, send);
      else throw new Error("invalid_recovery_job");
      const committed = await db.update(jobs).set({ finishedAt: payment.clock(), leaseUntil: null, payload: null }).where(fence);
      if (committed.rowCount) summary.finished++;
    } catch {
      const retryAt = new Date(+payment.clock() + (job.kind === "reconcile_payment" ? 5 : 1) * minute);
      const failed = await db.update(jobs).set({ leaseUntil: retryAt }).where(fence);
      if (!failed.rowCount) continue;
      if (job.attempts === 3) summary.exhausted++;
      else summary.retryable++;
    }
  }
  return summary;
}
