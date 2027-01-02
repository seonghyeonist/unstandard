import { and, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.mts";
import { jobs, orders, recoveryTokens, rooms } from "../db/schema.mts";
import type { RelationshipDeletionLog } from "./relationship-deletion-log.mts";
import { roomLifetimeMs } from "./session.mts";

const batchSize = 100;
const relationshipJobs = ["personal_card", "ai_report", "recovery_mail"];

function eligible(now: Date) {
  const stamp = now.toISOString();
  const paidCutoff = new Date(+now - roomLifetimeMs).toISOString();
  return sql`r.revoked_at is not null or o.state in ('refunded', 'disputed')
         or r.expires_at <= ${stamp}::timestamptz or o.paid_at <= ${paidCutoff}::timestamptz`;
}

export async function eraseRelationships(tx: Transaction, orderIds: string[], now: Date) {
  if (!orderIds.length) return 0;
  await tx.update(jobs).set({payload: null, finishedAt: sql`coalesce(${jobs.finishedAt}, ${now.toISOString()}::timestamptz)`, leaseUntil: null})
    .where(and(inArray(jobs.orderId, orderIds), inArray(jobs.kind, relationshipJobs),
      or(isNotNull(jobs.payload), isNotNull(jobs.leaseUntil), isNull(jobs.finishedAt))));
  await tx.delete(recoveryTokens).where(inArray(recoveryTokens.orderId, orderIds));
  return (await tx.delete(rooms).where(inArray(rooms.orderId, orderIds))).rowCount ?? 0;
}

async function purgeBatch(db: Database, log: Pick<RelationshipDeletionLog, "record">, now: Date) {
  return db.transaction(async (tx) => {
    // Payment transitions also lock the ledger row before changing the room.
    const expired = (await tx.execute<{order_id: string}>(sql`
      select r.order_id from b2c.orders o join b2c.rooms r on r.order_id = o.id
      where ${eligible(now)}
      order by r.expires_at, r.id limit ${batchSize} for update of o skip locked
    `)).rows.map(({order_id}) => order_id);
    // The independent log must commit before PostgreSQL can commit the deletion.
    if (expired.length) log.record(expired);
    return eraseRelationships(tx, expired, now);
  });
}

export async function purgeExpiredRelationships(db: Database, log: Pick<RelationshipDeletionLog, "record">, clock = () => new Date()) {
  const now = clock();
  let total = 0;
  for (;;) {
    const removed = await purgeBatch(db, log, now);
    total += removed;
    if (removed === batchSize) continue;
    const [result] = (await db.execute<{remaining: boolean}>(sql`
      select exists (select 1 from b2c.orders o join b2c.rooms r on r.order_id = o.id where ${eligible(now)}) as remaining
    `)).rows;
    return {purgedRooms: total, remaining: result.remaining};
  }
}

export async function replayRelationshipDeletions(db: Database, log: Pick<RelationshipDeletionLog, "list">, clock = () => new Date()) {
  const now = clock();
  let after = "";
  let purgedRooms = 0;
  for (;;) {
    const batch = log.list(after, batchSize);
    if (!batch.length) return {purgedRooms};
    purgedRooms += await db.transaction(async (tx) => {
      await tx.select({id: orders.id}).from(orders).where(inArray(orders.id, batch)).orderBy(orders.id).for("update");
      return eraseRelationships(tx, batch, now);
    });
    after = batch[batch.length - 1];
  }
}

export async function verifyRelationshipReplay(db: Pick<Database, "execute">, log: Pick<RelationshipDeletionLog, "list">) {
  let after = "";
  let records = 0;
  let remaining = 0;
  for (;;) {
    const batch = log.list(after, batchSize);
    if (!batch.length) return {records, remaining};
    const inLedger = sql.join(batch.map((id) => sql`${id}::uuid`), sql`, `);
    const [result] = (await db.execute<{remaining: number}>(sql`
      select count(distinct order_id)::integer as remaining from (
        select order_id from b2c.rooms where order_id in (${inLedger})
        union all select order_id from b2c.recovery_tokens where order_id in (${inLedger})
        union all select order_id from b2c.jobs where order_id in (${inLedger})
          and kind in ('personal_card', 'ai_report', 'recovery_mail')
          and (payload is not null or lease_until is not null or finished_at is null)
      ) r
    `)).rows;
    records += batch.length;
    remaining += result.remaining;
    after = batch[batch.length - 1];
  }
}
