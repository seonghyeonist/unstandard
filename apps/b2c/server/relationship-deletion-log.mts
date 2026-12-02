import { createHash } from "node:crypto";
import { chmodSync, closeSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";

const lineageId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function initializeRelationshipDeletionLog(path: string, lineage?: string) {
  if (!isAbsolute(path)) throw new Error("An absolute relationship deletion log path is required");
  if (lineage !== undefined && !lineageId.test(lineage)) throw new Error("invalid_relationship_lineage");
  closeSync(openSync(path, "wx", 0o600));
  const log = new DatabaseSync(path);
  try {
    log.exec("PRAGMA synchronous = FULL; CREATE TABLE deleted (order_id TEXT PRIMARY KEY) WITHOUT ROWID");
    if (lineage) {
      log.exec("CREATE TABLE restore_identity (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL)");
      log.prepare("INSERT INTO restore_identity VALUES (1, ?)").run(lineage);
    }
    chmodSync(path, 0o600);
  } finally {
    log.close();
  }
}

export function openRelationshipDeletionLog(path: string, readOnly = false, lineage?: string) {
  if (!isAbsolute(path)) throw new Error("An absolute relationship deletion log path is required");
  if (lineage !== undefined && !lineageId.test(lineage)) throw new Error("invalid_relationship_lineage");
  // SQLite's read/write constructor can create files. Require the initialized file first.
  closeSync(openSync(path, readOnly ? "r" : "r+"));
  const log = new DatabaseSync(path, {readOnly});
  try {
    log.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");
    const identified = log.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'restore_identity'").get();
    const bound = identified ? log.prepare("SELECT lineage FROM restore_identity WHERE id = 1").get()?.lineage : undefined;
    if ((identified && typeof bound !== "string") || bound !== lineage) throw new Error("relationship_deletion_log_lineage_mismatch");
    const read = log.prepare("SELECT order_id FROM deleted WHERE order_id > ? ORDER BY order_id LIMIT ?");
    const insert = readOnly ? null : log.prepare("INSERT OR IGNORE INTO deleted (order_id) VALUES (?)");
    return {
      record(orderIds: readonly string[]) {
        if (!insert) throw new Error("The relationship deletion log is read-only");
        // A malformed identifier must never poison an otherwise durable restore ledger.
        if (orderIds.some((id) => !lineageId.test(id))) throw new Error("invalid_relationship_deletion_record");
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
      async withReadSnapshot<T>(operation: () => Promise<T>): Promise<T> {
        if (!readOnly) throw new Error("relationship_deletion_log_snapshot_requires_read_only");
        log.exec("BEGIN");
        try {
          return await operation();
        } finally {
          log.exec("ROLLBACK");
        }
      },
      checkpoint() {
        const hash = createHash("sha256").update("b2c-relationship-log-v1\n").update(lineage ?? "").update("\n");
        let records = 0;
        for (const {order_id} of log.prepare("SELECT order_id FROM deleted ORDER BY order_id").iterate()) {
          if (typeof order_id !== "string" || !lineageId.test(order_id)) throw new Error("invalid_relationship_deletion_record");
          hash.update(order_id).update("\n");
          records++;
        }
        return {records, sha256: hash.digest("hex")};
      },
      close: () => log.close(),
    };
  } catch (error) {
    log.close();
    throw error;
  }
}

export type RelationshipDeletionLog = ReturnType<typeof openRelationshipDeletionLog>;
