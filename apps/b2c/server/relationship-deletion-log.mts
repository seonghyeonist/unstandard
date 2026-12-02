import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";

const lineageId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function relationshipDeletionCheckpoint(orderIds: Iterable<unknown>, lineage?: string) {
  const hash = createHash("sha256").update("b2c-relationship-log-v1\n").update(lineage ?? "").update("\n");
  let records = 0;
  let previous = "";
  for (const orderId of orderIds) {
    if (typeof orderId !== "string" || !lineageId.test(orderId) || orderId <= previous) {
      throw new Error("invalid_relationship_deletion_record");
    }
    hash.update(orderId).update("\n");
    records++;
    previous = orderId;
  }
  return {records, sha256: hash.digest("hex")};
}

function validateLedgerDirectory(path: string) {
  if (!isAbsolute(path)) throw new Error("An absolute relationship deletion log path is required");
  const directory = dirname(path);
  // SQLite opens by pathname. Keep the ledger and its sidecars inside a directory
  // controlled by the maintenance account, without symbolic links in the path.
  const stats = lstatSync(directory);
  if (!stats.isDirectory() || realpathSync(directory) !== normalize(directory) ||
      stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0) {
    throw new Error("relationship_deletion_log_unsafe_directory");
  }
  for (let parent = dirname(directory); ; parent = dirname(parent)) {
    const ancestor = lstatSync(parent);
    const writableWithoutStickyBit = (ancestor.mode & 0o022) !== 0 && (ancestor.mode & 0o1000) === 0;
    if (!ancestor.isDirectory() || (ancestor.uid !== 0 && ancestor.uid !== stats.uid) || writableWithoutStickyBit) {
      throw new Error("relationship_deletion_log_unsafe_directory");
    }
    if (parent === dirname(parent)) break;
  }
}

function validateLedgerFile(path: string, required: boolean) {
  const stats = lstatSync(path, {throwIfNoEntry: required});
  if (stats && (!stats.isFile() || stats.nlink !== 1 ||
      stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0)) {
    throw new Error("relationship_deletion_log_unsafe_file");
  }
}

function validateLedgerSidecars(path: string) {
  for (const suffix of ["-journal", "-wal", "-shm"]) validateLedgerFile(path + suffix, false);
}

export function initializeRelationshipDeletionLog(path: string, lineage?: string) {
  validateLedgerDirectory(path);
  if (lineage !== undefined && !lineageId.test(lineage)) throw new Error("invalid_relationship_lineage");
  validateLedgerSidecars(path);
  closeSync(openSync(path, "wx", 0o600));
  const log = new DatabaseSync(path);
  try {
    log.exec("PRAGMA synchronous = FULL; CREATE TABLE deleted (order_id TEXT PRIMARY KEY) WITHOUT ROWID");
    if (lineage) {
      log.exec("CREATE TABLE restore_identity (id INTEGER PRIMARY KEY CHECK (id = 1), lineage TEXT NOT NULL)");
      log.prepare("INSERT INTO restore_identity VALUES (1, ?)").run(lineage);
    }
  } finally {
    log.close();
  }
}

export function openRelationshipDeletionLog(path: string, readOnly = false, lineage?: string) {
  validateLedgerDirectory(path);
  if (lineage !== undefined && !lineageId.test(lineage)) throw new Error("invalid_relationship_lineage");
  // Check the existing file before SQLite's read/write constructor can create it.
  validateLedgerFile(path, true);
  validateLedgerSidecars(path);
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
        const rows = log.prepare("SELECT order_id FROM deleted ORDER BY order_id").iterate();
        return relationshipDeletionCheckpoint((function* () {
          for (const row of rows) yield row.order_id;
        })(), lineage);
      },
      close: () => log.close(),
    };
  } catch (error) {
    log.close();
    throw error;
  }
}

export type RelationshipDeletionLog = ReturnType<typeof openRelationshipDeletionLog>;
