import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client.mts";
import { jobs, rooms } from "../db/schema.mts";
import { roomLifetimeMs } from "./session.mts";

export async function purgeExpiredRelationships(db: Database, clock = () => new Date()) {
  const now = clock();
  const stamp = now.toISOString();
  const paidCutoff = new Date(+now - roomLifetimeMs).toISOString();
  return db.transaction(async (tx) => {
    // Payment transitions also lock the ledger row before changing the room.
    const expired = (await tx.execute<{id: string; order_id: string}>(sql`
      select r.id, r.order_id from b2c.orders o join b2c.rooms r on r.order_id = o.id
      where r.revoked_at is not null or o.state in ('refunded', 'disputed')
         or r.expires_at <= ${stamp}::timestamptz or o.paid_at <= ${paidCutoff}::timestamptz
      order by r.expires_at, r.id limit 100 for update of o skip locked
    `)).rows;
    for (const room of expired) {
      await tx.update(jobs).set({payload: null, finishedAt: now, leaseUntil: null}).where(
        and(eq(jobs.orderId, room.order_id), inArray(jobs.kind, ["personal_card", "ai_report"])));
      await tx.delete(rooms).where(eq(rooms.id, room.id));
    }
    return expired.length;
  });
}
