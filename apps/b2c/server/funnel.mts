import type { Database } from "../db/client.mts";
import { funnelEvents } from "../db/schema.mts";
import { digestToken } from "./session.mts";

export type FunnelEvent = typeof funnelEvents.$inferInsert.event;
export type FunnelMode = typeof funnelEvents.$inferInsert.mode;

export function createFunnelRecorder(db: Database, mode: FunnelMode) {
  return async (event: FunnelEvent, stableKey?: string) => {
    try {
      await db.insert(funnelEvents).values({event, mode,
        ...(stableKey ? {dedupeKey: digestToken([mode, event, stableKey].join(":"))} : {})}).onConflictDoNothing();
    } catch {
      console.error("b2c_funnel_write_failed");
    }
  };
}
