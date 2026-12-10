import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {handleRecoveryRequest} from "../server/recovery-coordinator.mjs";

test("external authority serializes operations, retains crashed holders, and rejects stale checkpoints", async () => {
  const contents = new Map();
  let tail = Promise.resolve();
  const storage = {
    transaction(operation) {
      const next = tail.then(() => operation({
        get: key => contents.get(key),
        put: (key, value) => contents.set(key, value),
        delete: key => contents.delete(key),
      }));
      tail = next.catch(() => {});
      return next;
    },
  };
  const lineage = randomUUID();
  const operator = "a".repeat(64);
  const maintainer = "b".repeat(64);
  const verifier = "c".repeat(64);
  const admission = "f".repeat(64);
  const env = {RECOVERY_LINEAGE: lineage, RECOVERY_OPERATOR_TOKEN: operator,
    RECOVERY_MAINTENANCE_TOKEN: maintainer, RECOVERY_VERIFIER_TOKEN: verifier, RECOVERY_ADMISSION_TOKEN: admission};
  const readAdmission = (token, credentials = env) => handleRecoveryRequest(storage, credentials,
    new Request("https://coordinator.example/write-admission", {headers: {authorization: "Bearer " + token}}));
  const request = async (action, token, operationId, body, credentials = env) => {
    const reply = await handleRecoveryRequest(storage, credentials, new Request("https://coordinator.example/" + action,
      {method: "POST", headers: {authorization: "Bearer " + token}, body: JSON.stringify({lineage, operationId, ...body})}));
    return {status: reply.status, body: await reply.json()};
  };
  const write = randomUUID();
  assert.equal((await readAdmission(operator)).status, 401);
  assert.equal((await readAdmission(admission, {...env, RECOVERY_ADMISSION_TOKEN: operator})).status, 503);
  assert.equal((await readAdmission(admission)).status, 503);
  assert.equal((await request("acquire", admission, write, {generation: 0})).status, 401);
  for (const value of [undefined, operator, maintainer]) {
    assert.equal((await request("acquire", maintainer, write, {generation: 0},
      {...env, RECOVERY_VERIFIER_TOKEN: value})).status, 503);
  }
  assert.equal((await request("acquire", verifier, write, {generation: 0})).status, 403);
  assert.equal((await request("publish", verifier, write, {generation: 0})).status, 403);
  assert.equal((await request("acquire", maintainer, write, {operationId: null, generation: 0})).status, 400);
  assert.equal((await request("acquire", maintainer, write, {operationId: [write], generation: 0})).status, 400);
  assert.equal(contents.has("active"), false);
  const restore = randomUUID();
  const other = randomUUID();
  const payload = {recordTags: ["b".repeat(43)], sha256: "d".repeat(64), records: 1, encryptedLedger: "b".repeat(64)};
  assert.equal((await request("acquire", "invalid", write, {generation: 0})).status, 401);
  assert.equal((await request("acquire", operator, restore, {generation: 0})).status, 409);
  assert.equal((await request("acquire", maintainer, write, {generation: 0})).status, 200);
  assert.equal((await request("release", maintainer, write)).status, 409);
  assert.equal((await request("publish", operator, write, {...payload, generation: 0})).status, 400);
  assert.equal((await request("publish", maintainer, write, {...payload, sha256: [payload.sha256], generation: 0})).status, 400);
  assert.equal(contents.has("head"), false);
  const initial = await request("publish", maintainer, write, {...payload, generation: 0});
  assert.equal(initial.status, 200);
  assert.equal(initial.body.generation, 1);
  const {receiptHash} = initial.body;
  assert.match(receiptHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(await request("publish", maintainer, write, {...payload, generation: 0}), initial);
  assert.equal((await request("publish", maintainer, write, {...payload, encryptedLedger: "a".repeat(64), generation: 0})).status, 409);
  assert.equal((await request("publish", maintainer, write, {...payload, sha256: "c".repeat(64), generation: 1})).status, 409);
  assert.equal((await request("release", maintainer, write)).status, 200);
  const writable = await readAdmission(admission);
  assert.equal(writable.status, 200);
  assert.equal(writable.headers.get("cache-control"), "no-store");
  assert.deepEqual(await writable.json(), {lineage, generation: 1, receiptHash});
  assert.equal((await request("acquire", operator, restore, {generation: 0})).status, 409);
  assert.equal((await request("acquire", operator, restore, {generation: 1, receiptHash: "e".repeat(64)})).status, 409);
  const contenders = await Promise.all([restore, other].map((id) => request("acquire", operator, id, {generation: 1, receiptHash})));
  assert.deepEqual(contenders.map(({status}) => status).sort(), [200, 409]);
  const holder = contenders[0].status === 200 ? restore : other;
  assert.deepEqual(contenders.find(({status}) => status === 200).body.checkpoint,
    {lineage, generation: 1, ...payload, receiptHash, previousReceiptHash: "0".repeat(64)});
  assert.equal((await request("acquire", operator, holder, {generation: 1, receiptHash})).status, 409);
  assert.equal((await request("acquire", maintainer, randomUUID(), {generation: 1, receiptHash})).status, 409);
  assert.equal((await request("release", maintainer, holder)).status, 409);
  assert.equal((await request("release", operator, holder)).status, 400);
  const fence = {generation: 1, phase: "locked", sha256: payload.sha256, receiptHash};
  assert.equal((await request("check", operator, holder, fence)).status, 200);
  assert.equal((await request("check", operator, holder, {...fence, receiptHash: "f".repeat(64)})).status, 409);
  assert.equal((await request("check", operator, holder, {...fence, phase: "verifying"})).status, 409);
  const transition = (id, expectedPhase, phase, generation = 1, sha256 = payload.sha256) =>
    request("transition", operator, id, {generation, sha256, receiptHash, expectedPhase, phase});
  assert.equal((await request("release", operator, holder, {disposition: "verified"})).status, 409);
  assert.equal((await transition(holder, "locked", "verified")).status, 403);
  assert.equal((await request("transition", operator, holder,
    {...fence, expectedPhase: "locked", phase: "restoring", receiptHash: "f".repeat(64)})).status, 409);
  assert.equal((await transition(holder, "locked", "restoring", 0)).status, 409);
  assert.equal((await transition(holder, "locked", "restoring", 1, "c".repeat(64))).status, 409);
  const starts = await Promise.all([0, 1].map(() => transition(holder, "locked", "restoring")));
  assert.deepEqual(starts.map(({status}) => status).sort(), [200, 409]);
  assert.equal((await request("release", operator, holder, {disposition: "aborted"})).status, 409);
  const held = await request("check", operator, holder, {...fence, phase: "restoring"});
  assert.deepEqual(held.body, {generation: 1, phase: "restoring",
    checkpoint: contenders.find(({status}) => status === 200).body.checkpoint});
  const replays = await Promise.all([0, 1].map(() => transition(holder, "restoring", "replaying")));
  assert.deepEqual(replays.map(({status}) => status).sort(), [200, 409]);
  assert.equal((await request("check", operator, holder, {...fence, phase: "restoring"})).status, 409);
  assert.deepEqual((await request("check", operator, holder, {...fence, phase: "replaying"})).body,
    {generation: 1, phase: "replaying"});
  assert.equal((await request("release", operator, holder, {disposition: "aborted"})).status, 409);
  assert.equal((await transition(holder, "replaying", "verifying")).status, 200);
  assert.equal((await transition(holder, "verifying", "verified")).status, 403);
  assert.equal((await request("release", verifier, holder, {disposition: "verified"})).status, 409);
  assert.deepEqual((await request("check", verifier, holder, {...fence, phase: "verifying"})).body,
    {generation: 1, phase: "verifying"});
  const finish = {...fence, expectedPhase: "verifying", phase: "verified"};
  assert.equal((await request("transition", verifier, holder, {...finish, receiptHash: "f".repeat(64)})).status, 409);
  assert.equal((await request("transition", verifier, holder, finish)).status, 200);
  assert.equal((await request("release", operator, holder, {disposition: "verified"})).status, 409);
  assert.equal((await request("release", verifier, holder, {disposition: "verified"})).status, 200);
  const interrupted = randomUUID();
  assert.equal((await request("acquire", operator, interrupted, {generation: 1, receiptHash})).status, 200);
  assert.equal((await request("transition", verifier, interrupted,
    {...fence, expectedPhase: "locked", phase: "restoring"})).status, 403);
  assert.equal((await transition(interrupted, "locked", "restoring")).status, 200);
  assert.equal((await transition(interrupted, "restoring", "quarantined")).status, 200);
  assert.equal((await request("transition", verifier, interrupted,
    {...finish, expectedPhase: "quarantined"})).status, 409);
  assert.equal((await request("acquire", maintainer, randomUUID(), {generation: 1, receiptHash})).status, 409);
  assert.equal((await request("release", operator, interrupted, {disposition: "verified"})).status, 409);
  assert.equal((await request("release", operator, interrupted, {disposition: "aborted"})).status, 409);
  assert.equal((await request("release", verifier, interrupted, {disposition: "aborted"})).status, 200);
  const unstarted = randomUUID();
  assert.equal((await request("acquire", operator, unstarted, {generation: 1, receiptHash})).status, 200);
  assert.equal((await request("release", operator, unstarted, {disposition: "aborted"})).status, 200);
  assert.equal((await request("acquire", operator, holder, {generation: 1, receiptHash})).status, 409);
  const next = randomUUID();
  assert.equal((await request("acquire", maintainer, next, {generation: 1, receiptHash})).status, 200);
  const secondPayload = {...payload, generation: 1, records: 2, sha256: "e".repeat(64)};
  const newTag = "c".repeat(43);
  const oldTag = payload.recordTags[0];
  const publishTags = (recordTags) => request("publish", maintainer, next, {...secondPayload, recordTags});
  assert.equal((await publishTags([newTag, newTag])).status, 400);
  assert.equal((await publishTags([newTag, oldTag])).status, 400);
  assert.equal((await publishTags(["a".repeat(43), newTag])).body.error, "checkpoint_not_append_only");
  const second = await publishTags([oldTag, newTag]);
  assert.equal(second.status, 200);
  assert.equal(second.body.generation, 2);
  assert.equal(contents.get("receipt:1").receiptHash, receiptHash);
  assert.deepEqual(contents.get("receipt:2"), {receiptHash: second.body.receiptHash,
    previousReceiptHash: receiptHash, generation: 2, sha256: secondPayload.sha256, firstSequence: 2, addedTags: [newTag]});
  assert.equal((await request("release", maintainer, next)).status, 200);
  assert.equal((await request("acquire", operator, randomUUID(), {generation: 1, receiptHash})).status, 409);
});
