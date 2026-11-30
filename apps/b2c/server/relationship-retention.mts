import { and, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.mts";
import { jobs, orders, recoveryTokens, rooms } from "../db/schema.mts";
import type { RelationshipDeletionLog } from "./relationship-deletion-log.mts";
import { roomLifetimeMs } from "./session.mts";

const batchSize = 100;

function eligible(now: Date) {
  const stamp = now.toISOString();
  const paidCutoff = new Date(+now - roomLifetimeMs).toISOString();
  return sql`r.revoked_at is not null or o.state in ('refunded', 'disputed')
         or r.expires_at <= ${stamp}::timestamptz or o.paid_at <= ${paidCutoff}::timestamptz`;
}

async function eraseRelationships(tx: Transaction, orderIds: string[], now: Date) {
  if (!orderIds.length) return 0;
  await tx.update(jobs).set({payload: null, finishedAt: sql`coalesce(${jobs.finishedAt}, ${now.toISOString()}::timestamptz)`, leaseUntil: null})
    .where(and(inArray(jobs.orderId, orderIds), inArray(jobs.kind, ["personal_card", "ai_report", "recovery_mail"]),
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
