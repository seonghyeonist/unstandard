// Offline only. Run from a clean checkout with Node 24 and a trusted full SHA.
// No provider access, credentials, deployment, or authorization to create a DB.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHmac, randomBytes} from "node:crypto";
import {registerHooks} from "node:module";
import {fileURLToPath} from "node:url";

const cwd = fileURLToPath(new URL("../../../../", import.meta.url));
const git = (...args) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  env: {PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1"},
}).trim();

let stage = "pin";
async function check() {
  assert.equal(process.versions.node.split(".")[0], "24");
  const pin = process.argv[2];
  assert.equal(process.argv.length, 3);
  assert.match(pin, /^[a-f0-9]{40}$/);
  assert.equal(git("rev-parse", "HEAD"), pin);
  stage = "tree";
  assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "");

  // Substitute just the platform superclass. Exercise the actual mock entry
  // point, queue signatures and storage transitions, never a remote Worker.
  stage = "mock";
  let networkAttempts = 0;
  globalThis.fetch = () => { networkAttempts++; throw Error("offline"); };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "cloudflare:workers") return next(specifier, context);
      const shim = "export class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env} }";
      return {shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(shim)};
    },
  });
  const {Retirement, default: control} = await import("./retirement-probe.mjs");
  hooks.deregister();
  assert.equal(control.fetch, undefined);
  const run = randomBytes(16).toString("hex");
  const object = randomBytes(32).toString("hex");
  const id = {equals: value => value === object, toString: () => object};
  const data = new Map();
  let alarm = null;
  let deletes = 0;
  const auth = [];
  const observations = [];
  const storage = {
    get: key => structuredClone(data.get(key)),
    put: (key, value) => { data.set(key, structuredClone(value)); },
    setAlarm: time => { alarm = time; },
    getAlarm: () => alarm,
    deleteAlarm: () => { alarm = null; },
    transaction: callback => callback(storage),
  };
  let now = Date.now();
  Date.now = () => now;
  globalThis.setTimeout = (fn, ms) => { now += ms; queueMicrotask(fn); };
  const env = {
    REHEARSAL_ID: run, SYNTHETIC_ORG: "org-mock", CONTROL_QUEUE: "local",
    CONTROL_KEY: randomBytes(32).toString("hex"),
    RETIREMENT: {
      idFromName: name => { assert.equal(name, run); return object; },
      get: value => { assert.equal(value, object); return restart(); },
    },
  };
  function restart() {
    const worker = new Retirement({id, storage}, env);
    const provider = worker.provider;
    worker.provider = async (url, options) => {
      if (options.method === "DELETE") deletes++;
      const response = await provider(url, options);
      const {pathname, searchParams} = new URL(url);
      if (pathname === "/api/v2/auth") auth.push(response.status);
      // Count complete inventory pairs, not an empty pagination tail as a second read.
      if (deletes && pathname === "/api/v2/projects") {
        const {projects} = await response.clone().json();
        const kind = searchParams.has("cursor") ? "tail" : searchParams.get("recoverable");
        observations.push([kind, projects.map(project => project.id)]);
      }
      return response;
    };
    return worker;
  }
  const sign = value => createHmac("sha256", env.CONTROL_KEY).update(value).digest("base64");
  async function command(action) {
    const nonce = randomBytes(16).toString("hex");
    const until = now + 110000;
    const signature = sign(JSON.stringify([run, nonce, action, until]));
    const body = {run, id: nonce, action, until, signature};
    let reply;
    let acknowledged = false;
    const REPLIES = {put(key, content, options) {
      assert.equal(key, nonce);
      assert.equal(options.expirationTtl, 600);
      reply = JSON.parse(content);
    }};
    await control.queue({queue: "local", messages: [{body, ack() { acknowledged = true; }}]},
      {...env, REPLIES});
    assert.ok(acknowledged && reply);
    assert.equal(sign(reply.payload), reply.signature);
    const receipt = JSON.parse(reply.payload);
    assert.equal(receipt.id, nonce);
    assert.equal(receipt.run, run);
    assert.equal(receipt.at, now);
    return receipt.result;
  }
  stage = "arm";
  const start = now;
  const lease = {org: "org-mock", run, start, createBy: start + 300000, due: start + 72000000};
  assert.deepEqual(await command("arm"), {...lease, name: "unstandard-rehearsal-" + run});
  assert.deepEqual(await command("status"), {object, lease, alarm: lease.due, round: 0});
  stage = "finish";
  const due = lease.createBy + 1;
  assert.deepEqual(await command("finish"), {state: "scheduled", due});
  const scheduled = await command("status");
  assert.deepEqual(scheduled.lease, {...lease, due, fallback: lease.due});
  assert.equal(scheduled.alarm, due);
  async function fire(expected) {
    assert.equal(alarm, expected);
    now = expected;
    alarm = null;
    await restart().alarm();
  }
  stage = "retry";
  await fire(due);
  const first = await command("status");
  assert.deepEqual(first.lastFailure, {round: 1, at: due});
  assert.deepEqual(auth, [200, 503]);
  assert.equal(first.round, 1);
  assert.equal(first.result, undefined);
  assert.equal(deletes, 0);
  assert.equal(first.alarm, due + 900000);
  stage = "retirement";
  await fire(due + 900000);
  const final = await command("status");
  assert.deepEqual(auth, [200, 503, 200]);
  const inventory = [["false", []], ["true", ["mock-" + run]], ["tail", []]];
  assert.deepEqual(observations, [...inventory, ...inventory]);
  assert.equal(final.round, 2);
  assert.equal(final.alarm, null);
  assert.deepEqual(final.result, {state: "recoverable", id: "mock-" + run, attempts: 1, verifiedAt: now, within24h: true});
  assert.equal(deletes, 1);
  assert.equal(data.get("mockDeleted"), true);
  assert.equal(alarm, null);
  await restart().alarm();
  assert.deepEqual(await command("status"), final);
  assert.equal(alarm, null);
  assert.equal(deletes, 1);
  assert.equal(networkAttempts, 0);
  console.log(JSON.stringify({sha: pin, offline: "PASS", mock: {
    scheduledHours: 20, retryMinutes: 15, rounds: final.round, inventoryPairs: observations.length / 3, deletes, state: final.result.state,
    alarm: final.alarm, networkAttempts,
  }, remote: "NOT RUN", release: "BLOCKED"}));
}
check().catch(() => {
  console.error(JSON.stringify({offline: "FAIL", stage, remote: "NOT RUN", release: "BLOCKED"}));
  process.exitCode = 1;
});
