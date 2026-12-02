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
  const env = {RECOVERY_LINEAGE: lineage, RECOVERY_OPERATOR_TOKEN: operator, RECOVERY_MAINTENANCE_TOKEN: maintainer};
  const request = async (action, token, operationId, body) => {
    const reply = await handleRecoveryRequest(storage, env, new Request("https://coordinator.example/" + action,
      {method: "POST", headers: {authorization: "Bearer " + token}, body: JSON.stringify({lineage, operationId, ...body})}));
    return {status: reply.status, body: await reply.json()};
  };
  const write = randomUUID();
  const restore = randomUUID();
  const other = randomUUID();
  const payload = {sha256: "d".repeat(64), records: 1, encryptedLedger: "b".repeat(64)};
  assert.equal((await request("acquire", "invalid", write, {generation: 0})).status, 401);
  assert.equal((await request("acquire", operator, restore, {generation: 0})).status, 409);
  assert.equal((await request("acquire", maintainer, write, {generation: 0})).status, 200);
  assert.equal((await request("release", maintainer, write)).status, 409);
  assert.equal((await request("publish", operator, write, {...payload, generation: 0})).status, 400);
  assert.equal((await request("publish", maintainer, write, {...payload, generation: 0})).body.generation, 1);
  assert.equal((await request("publish", maintainer, write, {...payload, generation: 0})).status, 409);
  assert.equal((await request("publish", maintainer, write, {...payload, records: 0, generation: 1})).status, 409);
  assert.equal((await request("release", maintainer, write)).status, 200);
  assert.equal((await request("acquire", operator, restore, {generation: 0})).status, 409);
  const contenders = await Promise.all([restore, other].map((id) => request("acquire", operator, id, {generation: 1})));
  assert.deepEqual(contenders.map(({status}) => status).sort(), [200, 409]);
  const holder = contenders[0].status === 200 ? restore : other;
  assert.deepEqual(contenders.find(({status}) => status === 200).body.checkpoint, {lineage, generation: 1, ...payload});
  assert.equal((await request("acquire", operator, holder, {generation: 1})).status, 409);
  assert.equal((await request("acquire", maintainer, randomUUID(), {generation: 1})).status, 409);
  assert.equal((await request("release", maintainer, holder)).status, 409);
  assert.equal((await request("release", operator, holder)).status, 400);
  assert.equal((await request("release", operator, holder, {disposition: "verified"})).status, 200);
  assert.equal((await request("acquire", operator, holder, {generation: 1})).status, 409);
});
