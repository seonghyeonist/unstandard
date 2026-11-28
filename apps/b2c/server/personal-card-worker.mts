import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.mts";
import { cards, jobs, members, orders, rooms } from "../db/schema.mts";
import { generatePersonalCard, parseCardInput } from "./personal-card.mts";
import { entitlementExpiresAt } from "./session.mts";

type Job = typeof jobs.$inferSelect;
const leaseMs = 60_000;

async function entitlement(tx: Transaction, orderId: string, clock: () => Date) {
  // Take the order lock before the room lock, matching the payment ledger transition.
  const [order] = await tx.select({state: orders.state, paidAt: orders.paidAt}).from(orders)
    .where(eq(orders.id, orderId)).for("update");
  if (order?.state !== "paid" || !order.paidAt) return null;
  const [buyer] = await tx.select({memberId: members.id, roomId: rooms.id, expiresAt: rooms.expiresAt,
    revokedAt: rooms.revokedAt, memberRevokedAt: members.revokedAt})
    .from(rooms).innerJoin(members, and(eq(members.roomId, rooms.id), eq(members.role, "buyer")))
    .where(eq(rooms.orderId, orderId)).for("update");
  if (!buyer || buyer.revokedAt || buyer.memberRevokedAt || entitlementExpiresAt(order.paidAt, buyer.expiresAt) <= clock()) return null;
  return buyer;
}

export async function runPersonalCardJobs(db: Database, clock = () => new Date(), maxJobs = 10,
  render: (input: Parameters<typeof generatePersonalCard>[0], reference: Date) =>
    ReturnType<typeof generatePersonalCard> | Promise<ReturnType<typeof generatePersonalCard>> = generatePersonalCard, orderId?: string) {
  for (let count = 0; count < maxJobs; count++) {
    const job = await db.transaction(async (tx) => {
      const now = clock();
      const [row] = (await tx.execute<{id: string}>(sql`
        select id from b2c.jobs
        where kind = 'personal_card' and payload is not null and finished_at is null
          and attempts < 3 ${orderId ? sql`and order_id = ${orderId}` : sql``}
          and (lease_until is null or lease_until <= ${now.toISOString()}::timestamptz)
        order by id limit 1 for update skip locked
      `)).rows;
      if (!row) return null;
      const [claimed] = await tx.update(jobs)
        .set({attempts: sql`${jobs.attempts} + 1`, leaseUntil: new Date(+now + leaseMs)})
        .where(eq(jobs.id, row.id)).returning();
      return claimed;
    });
    if (!job) return;
    const fence = and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts), isNull(jobs.finishedAt));
    const finish = (tx: Transaction, current: Job) => tx.update(jobs)
      .set({finishedAt: clock(), leaseUntil: null, payload: null}).where(eq(jobs.id, current.id));
    try {
      const buyer = await db.transaction((tx) => entitlement(tx, job.orderId, clock));
      const input = parseCardInput(job.payload?.input);
      const stamp = job.payload?.referenceTime;
      const reference = new Date(typeof stamp === "string" ? stamp : NaN);
      const output = buyer && input && Number.isFinite(+reference) ? await render(input, reference) : null;
      await db.transaction(async (tx) => {
        const currentBuyer = await entitlement(tx, job.orderId, clock);
        const [current] = await tx.select().from(jobs).where(fence).for("update");
        if (!current || !current.leaseUntil || current.leaseUntil <= clock()) return;
        if (output && currentBuyer) {
          await tx.insert(cards).values({roomId: currentBuyer.roomId, ownerMemberId: currentBuyer.memberId,
            kind: "personal", revision: job.revision, payload: output}).onConflictDoNothing();
        }
        await finish(tx, current);
      });
    } catch {
      await db.update(jobs).set({leaseUntil: new Date(+clock() + leaseMs)}).where(fence);
    }
  }
}
