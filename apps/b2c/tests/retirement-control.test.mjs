import {createHmac} from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../ops/recovery/retirement-control.mjs";

test("signed queue commands target one object and reject forged, stale or cross-run input", async () => {
  const run = "a".repeat(32);
  const id = "b".repeat(32);
  const key = "c".repeat(64);
  const sign = data => createHmac("sha256", key).update(data).digest("base64");
  const calls = [];
  const stub = {finish: value => { calls.push(value); return {state: "scheduled"}; }};
  let reply;
  const env = {CONTROL_QUEUE: "q", REHEARSAL_ID: run, CONTROL_KEY: key,
    RETIREMENT: {idFromName: value => value, get: value => { assert.equal(value, run); return stub; }},
    REPLIES: {put: (nonce, data) => { assert.equal(nonce, id); reply = JSON.parse(data); }}};
  async function send(target, until, action, forge = false) {
    const signature = sign(JSON.stringify([target, id, action, until]));
    const body = {run: target, id, action: forge ? "finish" : action, until, signature};
    await worker.queue({queue: "q", messages: [{body, ack() {}}]}, env);
    assert.equal(sign(reply.payload), reply.signature);
    return JSON.parse(reply.payload).result.state;
  }
  assert.equal(worker.fetch, undefined);
  const future = Date.now() + 60000;
  assert.equal(await send(id, future, "finish"), "rejected");
  assert.equal(await send(run, Date.now() - 1, "finish"), "rejected");
  assert.equal(await send(run, future, "status", true), "rejected");
  assert.equal(await send(run, future, "alarm"), "rejected");
  assert.deepEqual(calls, []);
  assert.equal(await send(run, future, "finish"), "scheduled");
  assert.deepEqual(calls, [run]);
});
