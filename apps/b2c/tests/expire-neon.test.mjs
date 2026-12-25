import assert from "node:assert/strict";
import test from "node:test";
import {expireNeon, neonAuthority} from "../ops/recovery/expire-neon.mjs";

const start = Date.UTC(2026, 11, 12);
const run = "a".repeat(32);
const org = "org-synthetic";
const owner = {id: org, name: "unstandard-synthetic-20261212-" + run, plan: "free"};
function identity(url, overrides = {}) {
  const result = {
    "/api/v2/auth": {auth_method: "api_key_org"},
    "/api/v2/users/me/organizations": {organizations: [owner]},
    ["/api/v2/organizations/" + org + "/api_keys"]: [{id: 1}],
    ...overrides,
  }[new URL(url).pathname];
  return result && Response.json(result);
}
const lease = {start, run, org, createBy: start + 60000, due: start + 72000000};
const clock = {now: () => lease.due, sleep: async () => {}};
const p = {org_id: org, id: "example-1", pg_version: 17,
  name: "unstandard-rehearsal-" + run, created_at: new Date(start + 1000).toISOString()};
const list = (active = [], recoverable = []) => ({active, recoverable, complete: true});
function setup(inventory) {
  const calls = [];
  return {org, run, calls, inventory, bindOnce: async (_, id) => id,
    removeBound: async (...args) => calls.push(args)};
}
test("lost create and delete responses require two recoverable reads", async () => {
  const reads = [list(), list([p]), list(), list([], [p]), list([], [p])];
  const a = setup(() => reads.shift());
  a.removeBound = async (...args) => {
    a.calls.push(args);
    throw Object.assign(Error(), {code: "outcome_unknown"});
  };
  assert.deepEqual(await expireNeon(lease, a, clock), {state: "recoverable", id: p.id, attempts: 1});
  assert.deepEqual(a.calls, [[run, p.id]]);
  assert.equal(reads.length, 0);
});
test("early trigger, incomplete, ambiguous or out-of-scope records never delete", async () => {
  const a = setup(() => assert.fail());
  assert.equal((await expireNeon(lease, a, {...clock, now: () => start})).state, "not_due");
  await assert.rejects(expireNeon({...lease, due: lease.due + 1}, a, clock), /invalid_neon_lease/);
  for (const snapshot of [list([p,p]), {...list([p]), complete: false}, list([p], [p]),
    ...[{org_id:"org-other"}, {name:"other"}, {created_at:"2020-01-01"}, {pg_version:16}]
      .map(change => list([{...p, ...change}]))]) {
    a.inventory = () => snapshot;
    await assert.rejects(expireNeon(lease, a, clock), /unsafe_neon/);
  }
  assert.deepEqual(a.calls, []);
});
test("durable binding mismatch and permission errors stop the runner", async () => {
  const a = setup(() => list([p]));
  await assert.rejects(expireNeon(lease, {...a, bindOnce: () => "other"}, clock), /binding_conflict/);
  assert.equal(a.calls.length, 0);
  a.removeBound = () => { throw Error("denied"); };
  await assert.rejects(expireNeon(lease, a, clock), /denied/);
});
test("accepted deletion without retirement is bounded and fails closed", async () => {
  for (const active of [[], [p]]) {
    const a = setup(() => list(active));
    await assert.rejects(expireNeon(lease, a, clock), /unverified/);
    assert.equal(a.calls.length, active.length * 3);
  }
});
test("HTTP adapter rechecks the binding and reconciles a lost response", async () => {
  let stored;
  const bindings = {bindOnce: (_, __, project) => stored ??= project, lookup: () => stored};
  let deleted = false;
  const requests = [];
  const authority = neonAuthority({org, run, bindings, organizationKey: "fixture"}, async (url, options) => {
    const info = identity(url);
    if (info) return info;
    const u = new URL(url);
    requests.push([options.method, u.pathname]);
    if (options.method === "DELETE") {
      deleted = true;
      throw Error("lost");
    }
    assert.equal(options.redirect, "manual");
    assert.equal(u.searchParams.get("org_id"), org);
    return Response.json({projects: u.searchParams.get("recoverable") === String(deleted) ? [p] : []});
  });
  await assert.rejects(authority.removeBound(run, p.id), /binding_conflict/);
  assert.equal((await expireNeon(lease, authority, clock)).state, "recoverable");
  assert.deepEqual(requests.filter(([method]) => method === "DELETE"), [["DELETE", "/api/v2/projects/example-1"]]);
  assert.equal(requests.length, 7);
});
test("partial HTTP 200 inventory cannot authorize a delete", async () => {
  for (const field of ["unavailable_project_ids", "unavailable"]) {
    const a = neonAuthority({org, run, organizationKey: "fixture"}, async url =>
      identity(url) ?? Response.json({projects: [p], [field]: ["unavailable-project"]}));
    await assert.rejects(expireNeon(lease, a, clock), /incomplete_neon_inventory/);
  }
});

import {NeonRetirement} from "../ops/recovery/neon-retirement.mjs";
test("alarm and pinned identity survive loss of the creating process", async t => {
  const state = new Map();
  const storage = {
    get: k => state.get(k), put: (k,v) => state.set(k,v),
    setAlarm: v => state.set("alarm", v), getAlarm: () => state.get("alarm"),
    deleteAlarm: () => state.delete("alarm"), transaction: fn => fn(storage),
  };
  const env = {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"};
  let current = start;
  let exists = false;
  let retired = false;
  t.mock.method(Date, "now", () => current);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "DELETE") {
      assert.equal(state.get("project"), p.id);
      retired = true;
      throw Error("lost");
    }
    const info = identity(url);
    if (info) return info;
    const match = new URL(url).searchParams.get("recoverable") === String(retired);
    return Response.json({projects: exists && match ? [p] : []});
  });
  const armed = await new NeonRetirement({storage}, env).arm();
  assert.equal(storage.getAlarm(), armed.due);
  await assert.rejects(new NeonRetirement({storage}, env).arm(), /already_armed/);
  exists = true;
  current = armed.due;
  await new NeonRetirement({storage}, env).alarm();
  assert.equal(state.get("result").state, "recoverable");
  assert.equal(state.get("result").within24h, true);
  assert.equal(storage.getAlarm(), undefined);
});
test("Workers fetch never follows a provider redirect", async () => {
  const a = neonAuthority({org, run, organizationKey: "fixture"}, async (_, options) => {
    assert.equal(options.redirect, "manual");
    return Response.redirect("https://example.invalid/", 307);
  });
  await assert.rejects(expireNeon(lease, a, clock), /neon_http_307/);
});
test("private finish preserves the emergency deadline across early failures", async t => {
  const state = new Map([["lease", lease], ["alarm", lease.due]]);
  const storage = {
    get: k => state.get(k), put: (k,v) => state.set(k,v),
    setAlarm: v => state.set("alarm", v), transaction: fn => fn(storage),
  };
  const env = {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"};
  const job = new NeonRetirement({storage}, env);
  let current = start;
  t.mock.method(Date, "now", () => current);
  t.mock.method(globalThis, "fetch", async () => new Response("", {status:503}));
  await assert.rejects(job.finish("other"), /invalid_neon_lease/);
  assert.equal(state.get("alarm"), lease.due);
  assert.deepEqual(await job.finish(run), {state:"scheduled", due:lease.createBy+1});
  for (let round = 1; round <= 4; round++) {
    current = state.get("alarm");
    assert.ok(current < lease.due);
    await job.alarm();
    assert.equal(state.get("lastFailure").round, round);
  }
  assert.equal(state.get("alarm"), lease.due);
  assert.deepEqual(await job.finish(run), {state:"due"});
  assert.equal(state.get("alarm"), lease.due);
  const result = {state:"recoverable", id:p.id};
  state.set("result", result);
  assert.deepEqual(await job.finish(run), result);
});

test("a singleton Neon cursor requires a complete empty tail in both inventories", async () => {
  const cursor = "2026-12-12T01:02:03.456789+00:00";
  for (const tail of [{projects: []}, {projects: [p]}, {projects: [], unavailable: ["x"]},
    {projects: [], pagination: {cursor}}, {projects: [], pagination: {cursor: "other"}}, {projects: [], pagination: {}}]) {
    const calls = [];
    const adapter = neonAuthority({org, run, organizationKey: "fixture"}, async url => {
      const info = identity(url);
      if (info) return info;
      const params = new URL(url).searchParams;
      assert.equal(params.get("org_id"), org);
      calls.push([params.get("recoverable"), params.get("cursor")]);
      if (params.get("recoverable") === "false") return Response.json({projects: []});
      return Response.json(params.has("cursor") ? tail : {projects: [p], pagination: {cursor}});
    });
    if (!tail.projects.length && (Object.keys(tail).length === 1 || tail.pagination?.cursor === cursor)) {
      assert.deepEqual(await adapter.inventory(), list([], [p]));
    } else {
      await assert.rejects(adapter.inventory(), /neon_inventory/);
    }
    assert.deepEqual(calls, [["false", null], ["true", null], ["true", cursor]]);
  }
});

test("wrong Neon identity cannot arm even when both project lists would be empty", async () => {
  const path = "/api/v2/organizations/" + org + "/api_keys";
  for (const overrides of [
    {"/api/v2/auth": {auth_method: "api_key_user"}},
    ...[[owner, owner], [], ...[{plan: "launch"}, {id: "org-other"}, {name: "other"}]
      .map(change => [{...owner, ...change}])].map(organizations => ({"/api/v2/users/me/organizations": {organizations}})),
    {[path]: [{id: 2, project_id: "other"}]}, {[path]: []}, {[path]: [{id: 1}, {id: 2}]},
  ]) {
    let projects = 0;
    const job = new NeonRetirement({storage: {}},
      {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"}, async url => {
        if (new URL(url).pathname === "/api/v2/projects") projects++;
        return identity(url, overrides) ?? Response.json({projects: []});
      });
    await assert.rejects(job.arm(), /invalid_neon_(organization|key_scope)/);
    assert.equal(projects, 0);
  }
});

test("a replacement key from a different organization cannot read or delete on alarm", async () => {
  const state = new Map([["lease", lease]]);
  const storage = {
    get: k => state.get(k), put: (k, v) => state.set(k, v),
    setAlarm: v => state.set("alarm", v), transaction: fn => fn(storage),
  };
  const calls = [];
  const job = new NeonRetirement({storage},
    {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"}, async (url, options) => {
      calls.push([options.method, new URL(url).pathname]);
      return identity(url, {"/api/v2/users/me/organizations": {organizations: [{...owner, id: "org-other"}]}});
    });
  const now = Date.now();
  state.set("lease", {...lease, start: now - 600000, createBy: now - 300000, due: now});
  await job.alarm();
  assert.deepEqual(calls, [["GET", "/api/v2/auth"], ["GET", "/api/v2/users/me/organizations"]]);
  assert.equal(state.get("lastFailure").round, 1);
  assert.ok(state.get("alarm") > now);
  assert.equal(state.has("result"), false);
});


test("duplicate alarms cannot consume the early finish fallback or final retry", async t => {
  const state = new Map([["lease", lease]]);
  const storage = {
    get: k => state.get(k), put: (k, v) => state.set(k, v),
    setAlarm: v => state.set("alarm", v), transaction: fn => fn(storage),
  };
  let now = start, calls = 0;
  t.mock.method(Date, "now", () => now);
  const env = {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"};
  const job = () => new NeonRetirement({storage}, env, async () => {
    calls++;
    return new Response(null, {status: 503});
  });
  await job().finish(run);
  for (let i = 1; i <= 8; i++) {
    now = state.get("alarm");
    await job().alarm();
    const next = state.get("alarm");
    assert.ok(next > now);
    if (i === 4) assert.equal(next, lease.due);
    if (i === 8) assert.equal(next, start + 1410 * 60000);
    state.delete("alarm");
    await job().alarm();
    assert.equal(state.get("alarm"), next);
    assert.equal(state.get("round"), i);
    assert.equal(calls, i);
  }
  now = state.get("alarm");
  await assert.rejects(job().alarm(), /unverified/);
  assert.equal(calls, 9);
  assert.equal(state.has("result"), false);
});

test("late recovery remains possible but never counts as on time", async t => {
  const state = new Map([["lease", lease]]);
  const storage = {
    get: k => state.get(k), put: (k, v) => state.set(k, v),
    setAlarm: v => state.set("alarm", v), transaction: fn => fn(storage),
    deleteAlarm: () => state.delete("alarm"),
  };
  t.mock.method(Date, "now", () => start + 24 * 3600000 + 1);
  t.mock.method(globalThis, "setTimeout", fn => fn());
  const env = {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: "fixture"};
  await new NeonRetirement({storage}, env, async (url, opts) => {
    assert.equal(opts.method, "GET");
    return identity(url) ?? Response.json({
      projects: new URL(url).searchParams.get("recoverable") === "true" ? [p] : [],
    });
  }).alarm();
  assert.equal(state.get("result").state, "recoverable");
  assert.equal(state.get("result").within24h, false);
  assert.equal(state.has("alarm"), false);
});

test("empty cursor inventories cannot attest retirement or authorize a delete", async () => {
  for (const cursor of ["", "unexpected"]) {
    let deletes = 0;
    const adapter = neonAuthority({org, run, organizationKey: "fixture"}, async (url, options) => {
      if (options.method === "DELETE") {deletes++; throw Error("unexpected delete");}
      return identity(url) ?? Response.json({projects: [], pagination: {cursor}});
    });
    if (cursor === "") {
      assert.deepEqual(await adapter.inventory(), list());
      await assert.rejects(expireNeon(lease, adapter, clock), /neon_retirement_unverified/);
    } else {
      await assert.rejects(adapter.inventory(), /incomplete_neon_inventory/);
    }
    assert.equal(deletes, 0);
  }
});
