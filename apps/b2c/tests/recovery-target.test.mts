import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {mkdtempSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {matchRecoveryUrl, verifyRecoveryTargetIdentity, type RecoveryTarget} from "../server/recovery-target.mts";
import {quotas, endpointDefaults} from "../server/launch-capacity.mts";
import type {NeonRecoveryTarget} from "../server/recovery-neon.mts";
import {recoveryReceiptHash} from "../server/recovery-receipt.mjs";
import {recoveryRecordTags, openRecoveryLedger, sealLocalDeletionLedger, sealRecoveryLedger, verifySealedDeletionLedger} from "../server/recovery-envelope.mts";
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
  const target: NeonRecoveryTarget = {host: "ep-restore.us-east-2.aws.neon.tech", port: 5432,
    database: "unstandard_b2c", role: "restore_runner", lineage, targetId: randomUUID(),
    organizationId: "org-reference", projectId: "fixture-project", branchId: "br-restore",
    parentBranchId: "br-source", endpointId: "ep-restore"};
  const connectionString = "postgresql://restore_runner:fixture@" + target.host + "/unstandard_b2c";
  const checkpoint = {lineage, generation: 1, ...relationshipDeletionCheckpoint([orderId], lineage)};
  const ledgerKey = randomBytes(32);
  const previousReceiptHash = "0".repeat(64);
  const draft = {...sealRecoveryLedger(checkpoint, Buffer.from(orderId), ledgerKey), previousReceiptHash,
    recordTags: recoveryRecordTags([orderId], lineage, ledgerKey)};
  const receiptHash = await recoveryReceiptHash(draft, previousReceiptHash);
  const envelope = {...draft, receiptHash};
  const input = {authority: "https://authority.example.com", operationId: randomUUID(),
    operatorToken: "a".repeat(64), checkpoint: {...checkpoint, receiptHash}, target, connectionString, ledgerKey,
    neonApiKey: "fixture-token-for-neon"};
  const metadata = {
    project: {id: target.projectId, org_id: target.organizationId, pg_version: 17,
      settings: {quota: quotas}, default_endpoint_settings: endpointDefaults},
    branch: {id: target.branchId, project_id: target.projectId, parent_id: target.parentBranchId,
      default: false, protected: false, current_state: "ready"},
    endpoint: {id: target.endpointId, project_id: target.projectId, branch_id: target.branchId,
      host: target.host, type: "read_write", disabled: false, ...endpointDefaults},
  };
  const metadataFetch = (authority: () => Response, provider = metadata): typeof fetch => async (input, options) => {
    const url = new URL(String(input));
    if (url.hostname === "authority.example.com") return authority();
    assert.equal(url.origin, "https://console.neon.tech");
    assert.equal(options?.method, "GET");
    assert.equal(options?.redirect, "error");
    if (url.pathname.endsWith("/branches/" + target.branchId)) return Response.json({branch: provider.branch});
    if (url.pathname.endsWith("/endpoints/" + target.endpointId)) return Response.json({endpoint: provider.endpoint});
    if (url.pathname.endsWith("/endpoints")) {
      const group = {size: {min: 1, max: 1}, allow_readable_secondaries: false, computes: [{role: "read_write"}]};
      return Response.json({endpoints: [{...provider.endpoint, group},
        {...provider.endpoint, group, id: "ep-source", branch_id: target.parentBranchId, host: "ep-source.us-east-2.aws.neon.tech"}]});
    }
    assert.equal(url.pathname, "/api/v2/projects/" + target.projectId);
    return Response.json({project: provider.project});
  };
  let probes = 0;
  const inspectRecoveryTarget = async () => { probes++; };
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget, fetch: metadataFetch(() => Response.json({}, {status: 409})),
  }), /recovery_operation_not_acquired/);
  await assert.rejects(prepareRecovery({...input, ledgerKey: randomBytes(32)}, {
    inspectRecoveryTarget, fetch: metadataFetch(() => Response.json({generation: 1, checkpoint: envelope})),
  }), /invalid_recovery_envelope/);
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget, fetch: metadataFetch(() => { throw new Error("authority_offline"); }),
  }), /authority_offline/);
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget, fetch: metadataFetch(() => Response.json({generation: 1,
      checkpoint: {...envelope, previousReceiptHash: "a".repeat(64)}})),
  }), /recovery_receipt_mismatch/);
  const wrongTags = {...envelope, recordTags: ["a".repeat(43)]};
  wrongTags.receiptHash = await recoveryReceiptHash(wrongTags, previousReceiptHash);
  await assert.rejects(prepareRecovery({...input, checkpoint: {...checkpoint, receiptHash: wrongTags.receiptHash}}, {
    inspectRecoveryTarget, fetch: metadataFetch(() => Response.json({generation: 1, checkpoint: wrongTags})),
  }), /recovery_record_tags_mismatch/);
  for (const bad of [
    {...metadata, project: {...metadata.project, org_id: "org-other"}},
    {...metadata, branch: {...metadata.branch, default: true}},
    {...metadata, branch: {...metadata.branch, protected: true}},
    {...metadata, endpoint: {...metadata.endpoint, branch_id: "br-other"}},
    {...metadata, endpoint: {...metadata.endpoint, host: "ep-other.us-east-2.aws.neon.tech"}},
  ]) {
    await assert.rejects(prepareRecovery(input, {
      inspectRecoveryTarget, fetch: metadataFetch(() => { throw new Error("unexpected_lock"); }, bad),
    }), /neon_recovery_metadata_mismatch/);
  }
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget, fetch: async () => Response.json({}, {status: 503}),
  }), /neon_recovery_metadata_unavailable/);
  assert.equal(probes, 0);
  const prepared = await prepareRecovery(input, {
    inspectRecoveryTarget, fetch: metadataFetch(() => Response.json({generation: 1, checkpoint: envelope})),
  });
  assert.deepEqual(prepared, {operationId: input.operationId, orderIds: [orderId]});
  assert.equal(probes, 1);
  await assert.rejects(prepareRecovery(input, {
    inspectRecoveryTarget,
    fetch: async (url, options) => metadataFetch(() => Response.json({generation: 1, checkpoint: envelope}),
      probes > 1 ? {...metadata, endpoint: {...metadata.endpoint, branch_id: "br-changed"}} : metadata)(url, options),
  }), /neon_recovery_metadata_mismatch/);
  assert.equal(probes, 2);
  const now = Date.now();
  const created_at = new Date(now - 60_000).toISOString();
  const restorePointUtc = "2026-01-01T00:00:00.000001Z";
  target.rehearsal = {restorePointUtc, firstDeletionUtc: "2026-01-01T00:00:00.000002Z",
    activeOrderId: randomUUID(), settlementOrderId: orderId};
  const pinned = {...metadata, branch: {...metadata.branch, parent_timestamp: restorePointUtc}};
  const api = (provider = pinned as typeof metadata) => metadataFetch(() => Response.json({generation: 1, checkpoint: envelope}), provider);
  await assert.rejects(prepareRecovery(input, {inspectRecoveryTarget, fetch: api()}, true),
    /recovery_neon_branch_expiry_invalid/);
  const expiry = {created_at, expires_at: new Date(now - 60_000 + 86_400_000).toISOString()};
  const expires = {...pinned, branch: {...pinned.branch, ...expiry}};
  for (const parent_timestamp of [undefined, "2026-01-01T00:00:00.000009Z"]) {
    await assert.rejects(prepareRecovery(input, {inspectRecoveryTarget,
      fetch: api({...expires, branch: {...expires.branch, parent_timestamp}} as typeof metadata)}, true),
    /recovery_neon_restore_point_mismatch/);
  }
  await assert.rejects(prepareRecovery({...input, target: {...target, rehearsal: {...target.rehearsal,
    firstDeletionUtc: restorePointUtc}}}, {inspectRecoveryTarget, fetch: api(expires)}, true),
  /recovery_neon_restore_point_mismatch/);
  assert.equal(probes, 2);
  await prepareRecovery(input, {inspectRecoveryTarget, fetch: api(expires)}, true);
  const recentPoint = new Date(now - 120_000).toISOString();
  const recent = {...target, rehearsal: {...target.rehearsal, restorePointUtc: recentPoint,
    firstDeletionUtc: new Date(now - 30_000).toISOString()}};
  const early = {...expires, branch: {...expires.branch, parent_timestamp: recentPoint}};
  await assert.rejects(prepareRecovery({...input, target: recent}, {inspectRecoveryTarget, fetch: api(early)}, true),
    /recovery_neon_restore_point_mismatch/);
  const overDay = {...expires, branch: {...expires.branch,
    expires_at: expiry.expires_at.replace("Z", "001Z")}};
  await assert.rejects(prepareRecovery(input, {inspectRecoveryTarget, fetch: api(overDay)}, true),
    /recovery_neon_branch_expiry_invalid/);
  const extended = {...expires, branch: {...expires.branch, expires_at: new Date(now + 86_400_000).toISOString()}};
  await assert.rejects(prepareRecovery(input, {inspectRecoveryTarget,
    fetch: async (url, options) => api(probes > 3 ? extended : expires)(url, options)}, true),
  /recovery_neon_branch_expiry_invalid/);
  assert.equal(probes, 4);
  const restoring = (phase: string) => ({
    inspectRecoveryTarget,
    fetch: metadataFetch(() => Response.json({generation: 1, phase, checkpoint: envelope}), expires),
  });
  await assert.rejects(prepareRecovery(input, restoring("locked"), true, true),
    /recovery_authority_checkpoint_mismatch/);
  assert.equal(probes, 4);
  const held = restoring("restoring");
  await prepareRecovery(input, {...held, fetch: async (url, init) => {
    if (new URL(String(url)).hostname === "authority.example.com") {
      assert.equal(new URL(String(url)).pathname, "/check");
      assert.deepEqual(JSON.parse(String(init?.body)), {operationId: input.operationId,
        lineage, generation: 1, receiptHash, phase: "restoring", sha256: checkpoint.sha256});
    }
    return held.fetch(url, init);
  }}, true, true);
  assert.equal(probes, 5);
});
