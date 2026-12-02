import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initializeRelationshipDeletionLog, openRelationshipDeletionLog } from "../server/relationship-deletion-log.mts";

test("a checkpoint and paginated replay reads share a SQLite snapshot until completion", async () => {
  const directory = mkdtempSync(join(tmpdir(), "b2c-deletion-snapshot-"));
  const path = join(directory, "ledger.sqlite");
  const lineage = "cc000000-0000-4000-8000-000000000000";
  const orderId = "dd000000-0000-4000-8000-000000000000";
  try {
    initializeRelationshipDeletionLog(path, lineage);
    const reader = openRelationshipDeletionLog(path, true, lineage);
    const competing = new DatabaseSync(path);
    try {
      competing.exec("PRAGMA busy_timeout = 0");
      const append = competing.prepare("INSERT INTO deleted (order_id) VALUES (?)");
      await assert.rejects(reader.withReadSnapshot(async () => {
        assert.equal(reader.checkpoint().records, 0);
        await Promise.resolve();
        assert.throws(() => append.run(orderId), /database is locked/);
        assert.deepEqual(reader.list("", 100), []);
        throw new Error("fixture replay failed");
      }), /fixture replay failed/);
      append.run(orderId);
      await reader.withReadSnapshot(async () => {
        assert.equal(reader.checkpoint().records, 1);
        assert.deepEqual(reader.list("", 100), [orderId]);
      });
    } finally {
      competing.close();
      reader.close();
    }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});
