import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {mkdtempSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {matchRecoveryUrl, verifyRecoveryTargetIdentity, type RecoveryTarget} from "../server/recovery-target.mts";
import {openRecoveryLedger, sealLocalDeletionLedger, sealRecoveryLedger, verifySealedDeletionLedger} from "../server/recovery-envelope.mts";
import {initializeRelationshipDeletionLog, openRelationshipDeletionLog} from "../server/relationship-deletion-log.mts";

test("remote recovery binds the canonical endpoint, role, lineage and post-restore target identity", () => {
  const target: RecoveryTarget = {host: "ep-restore.us-east-2.aws.neon.tech", port: 5432,
    database: "unstandard_b2c", role: "restore_runner", lineage: randomUUID(), targetId: randomUUID()};
  const url = "postgresql://restore_runner:fixture@" + target.host + "/unstandard_b2c";
  assert.equal(matchRecoveryUrl(url, target).hostname, target.host);
  for (const bad of [url.replace(target.host, "127.0.0.1"), url + "?sslmode=disable",
    url.replace(target.host, target.host + ":5433"), url.replace("restore_runner", "other"),
    url.replace("unstandard_b2c", "postgres")]) {
    assert.throws(() => matchRecoveryUrl(bad, target), /recovery_target_url_mismatch/);
  }
  const valid = {database: target.database, role: target.role, lineage: target.lineage, target_id: target.targetId,
    restricted: true, writable_primary: true};
  verifyRecoveryTargetIdentity([valid], target);
  for (const mismatch of [{lineage: randomUUID()}, {target_id: randomUUID()}, {restricted: false}, {writable_primary: false}]) {
    assert.throws(() => verifyRecoveryTargetIdentity([{...valid, ...mismatch}], target), /recovery_target_identity_mismatch/);
  }
});

test("encrypted checkpoint round-trips a paginated deletion ledger", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "b2c-offhost-checkpoint-"));
  const path = join(directory, "ledger.sqlite");
  const lineage = randomUUID();
  const ids = Array.from({length: 104}, () => randomUUID()).sort();
  const key = randomBytes(32);
  try {
    initializeRelationshipDeletionLog(path, lineage);
    const log = openRelationshipDeletionLog(path, false, lineage);
    log.record(ids);
    const expected = {lineage, generation: 3, ...log.checkpoint()};
    log.close();
    const sealed = await sealLocalDeletionLedger(path, lineage, 3, key);
    assert.deepEqual(verifySealedDeletionLedger(sealed, expected, key), ids);
    const incomplete = sealRecoveryLedger(expected, Buffer.from(ids.slice(1).join("\n")), key);
    assert.throws(() => verifySealedDeletionLedger(incomplete, expected, key), /recovery_ledger_checkpoint_mismatch/);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test("the external ledger bundle authenticates ciphertext and its pinned metadata", () => {
  const key = randomBytes(32);
  const checkpoint = {lineage: randomUUID(), generation: 4, records: 1, sha256: "e".repeat(64)};
  const ledger = Buffer.from("synthetic ledger");
  const envelope = sealRecoveryLedger(checkpoint, ledger, key);
  assert.deepEqual(openRecoveryLedger(envelope, checkpoint, key), ledger);
  assert.throws(() => openRecoveryLedger(envelope, {...checkpoint, generation: 3}, key), /invalid_recovery_envelope/);
  assert.throws(() => openRecoveryLedger(envelope, checkpoint, randomBytes(32)), /invalid_recovery_envelope/);
  const tampered = Buffer.from(envelope.encryptedLedger, "base64url");
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => openRecoveryLedger({...envelope, encryptedLedger: tampered.toString("base64url")}, checkpoint, key),
    /invalid_recovery_envelope/);
});

test("restore preflight obtains one trusted grant before probing the pinned database", async () => {
  const {prepareRecovery} = await import("../server/recovery-preflight.mts");
  const {relationshipDeletionCheckpoint} = await import("../server/relationship-deletion-log.mts");
  const lineage = randomUUID(), orderId = randomUUID();
  const target: RecoveryTarget = {host: "ep-restore.us-east-2.aws.neon.tech", port: 5432,
    database: "unstandard_b2c", role: "restore_runner", lineage, targetId: randomUUID()};
  const connectionString = "postgresql://restore_runner:fixture@" + target.host + "/unstandard_b2c";
  const checkpoint = {lineage, generation: 1, ...relationshipDeletionCheckpoint([orderId], lineage)};
  const ledgerKey = randomBytes(32);
  const envelope = sealRecoveryLedger(checkpoint, Buffer.from(orderId), ledgerKey);
  const input = {authority: "https://authority.example.com", operationId: randomUUID(),
    operatorToken: "a".repeat(64), checkpoint, target, connectionString, ledgerKey};
  let probes = 0;
  const inspectRecoveryTarget = async () => { probes++; };
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget, fetch: async () => Response.json({}, {status: 409}),
  }), /recovery_operation_not_acquired/);
  await assert.rejects(prepareRecovery({...input, ledgerKey: randomBytes(32)}, {
    inspectRecoveryTarget, fetch: async () => Response.json({generation: 1, checkpoint: envelope}),
  }), /invalid_recovery_envelope/);
  assert.equal(probes, 0);
  const prepared = await prepareRecovery(input, {
    inspectRecoveryTarget, fetch: async () => Response.json({generation: 1, checkpoint: envelope}),
  });
  assert.deepEqual(prepared, {operationId: input.operationId, orderIds: [orderId]});
  assert.equal(probes, 1);
});
