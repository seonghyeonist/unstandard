import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { lt, sql } from "drizzle-orm";
import type { Database } from "../db/client.mts";
import { paymentRateLimits } from "../db/schema.mts";

const limits = {
  "invite-create": {limit: 10, milliseconds: 60 * 60_000},
  "invite-claim": {limit: 10, milliseconds: 10 * 60_000},
  "card-input": {limit: 10, milliseconds: 60 * 60_000},
  "pair-write": {limit: 60, milliseconds: 60_000},
};

export type ProductRateScope = keyof typeof limits;

export function productRate(db: Database, key: string | Buffer, clock = () => new Date()) {
  return async (scope: ProductRateScope, ip: string | undefined) => {
    if (!ip || !isIP(ip)) return 503;
    const now = clock();
    const {limit, milliseconds} = limits[scope];
    const expiresAt = new Date(+now + milliseconds);
    const address = ip.toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
    const digest = createHmac("sha256", key).update("product:" + scope + "\0" + address).digest("hex");
    await db.delete(paymentRateLimits).where(lt(paymentRateLimits.expiresAt, now));
    const [row] = await db.insert(paymentRateLimits).values({key: digest, count: 1, expiresAt})
      .onConflictDoUpdate({target: paymentRateLimits.key, set: {
        count: sql`case when ${paymentRateLimits.expiresAt} <= ${now.toISOString()}::timestamptz then 1
          else least(${paymentRateLimits.count} + 1, ${limit + 1}) end`,
        expiresAt: sql`case when ${paymentRateLimits.expiresAt} <= ${now.toISOString()}::timestamptz
          then ${expiresAt.toISOString()}::timestamptz else ${paymentRateLimits.expiresAt} end`,
      }}).returning({count: paymentRateLimits.count});
    return row.count > limit ? 429 : 200;
  };
}
