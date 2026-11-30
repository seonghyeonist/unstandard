import { chmodSync, closeSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function initializeRelationshipDeletionLog(path: string) {
  if (!isAbsolute(path)) throw new Error("An absolute relationship deletion log path is required");
  closeSync(openSync(path, "wx", 0o600));
  const log = new DatabaseSync(path);
  try {
    log.exec("PRAGMA synchronous = FULL; CREATE TABLE deleted (order_id TEXT PRIMARY KEY) WITHOUT ROWID");
    chmodSync(path, 0o600);
  } finally {
    log.close();
  }
}

export function openRelationshipDeletionLog(path: string, readOnly = false) {
  if (!isAbsolute(path)) throw new Error("An absolute relationship deletion log path is required");
  // SQLite's read/write constructor can create files. Require the initialized file first.
  closeSync(openSync(path, readOnly ? "r" : "r+"));
  const log = new DatabaseSync(path, {readOnly});
  try {
    log.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");
    const read = log.prepare("SELECT order_id FROM deleted WHERE order_id > ? ORDER BY order_id LIMIT ?");
    const insert = readOnly ? null : log.prepare("INSERT OR IGNORE INTO deleted (order_id) VALUES (?)");
    return {
      record(orderIds: readonly string[]) {
        if (!insert) throw new Error("The relationship deletion log is read-only");
        log.exec("BEGIN IMMEDIATE");
        try {
          for (const id of orderIds) insert.run(id);
          log.exec("COMMIT");
        } catch (error) {
          log.exec("ROLLBACK");
          throw error;
        }
      },
      list(after: string, limit: number) {
        return read.all(after, limit).map((item) => String(item.order_id));
      },
      close: () => log.close(),
    };
  } catch (error) {
    log.close();
    throw error;
  }
}

export type RelationshipDeletionLog = ReturnType<typeof openRelationshipDeletionLog>;
