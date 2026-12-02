import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initializeRelationshipDeletionLog, openRelationshipDeletionLog } from "../server/relationship-deletion-log.mts";

test("a checkpoint and paginated replay reads share a SQLite snapshot until completion", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "b2c-deletion-snapshot-"));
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

test("deletion ledgers require a private directory and refuse aliased files and SQLite sidecars", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "b2c-deletion-path-"));
  const path = join(directory, "ledger.sqlite");
  const alias = directory + "-alias";
  try {
    const nested = mkdtempSync(join(directory, "private-"));
    chmodSync(directory, 0o770);
    assert.throws(() => initializeRelationshipDeletionLog(join(nested, "ledger.sqlite")), /unsafe_directory/);
    chmodSync(directory, 0o750);
    assert.throws(() => initializeRelationshipDeletionLog(path), /unsafe_directory/);
    chmodSync(directory, 0o700);
    initializeRelationshipDeletionLog(path);
    symlinkSync(directory, alias);
    assert.throws(() => openRelationshipDeletionLog(join(alias, "ledger.sqlite"), true), /unsafe_directory/);
    symlinkSync(path, join(directory, "linked.sqlite"));
    assert.throws(() => openRelationshipDeletionLog(join(directory, "linked.sqlite"), true), /unsafe_file/);
    const hardlink = join(directory, "hard.sqlite");
    linkSync(path, hardlink);
    assert.throws(() => openRelationshipDeletionLog(path), /unsafe_file/);
    rmSync(hardlink);
    for (const suffix of ["-journal", "-wal", "-shm"]) {
      symlinkSync(path, path + suffix);
      assert.throws(() => openRelationshipDeletionLog(path), /unsafe_file/);
      rmSync(path + suffix);
    }
    chmodSync(path, 0o644);
    assert.throws(() => openRelationshipDeletionLog(path, true), /unsafe_file/);
    chmodSync(path, 0o600);
    const log = openRelationshipDeletionLog(path, true);
    log.close();
  } finally {
    rmSync(alias, {force: true});
    rmSync(directory, {recursive: true, force: true});
  }
});
