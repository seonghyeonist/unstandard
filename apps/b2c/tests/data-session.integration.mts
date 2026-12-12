import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { connectDatabase, databaseTarget } from "../db/client.mts";
import { cards, funnelEvents, invites, members, orders, paymentEvents, rooms, rounds, sessions, submissions } from "../db/schema.mts";
import { createAppServer } from "../server/http.mts";
import { createFetchAdapter } from "../server/fetch-adapter.mts";
import { createRuntime } from "../server/runtime.mts";
import { createRepository } from "../server/repository.mts";
import { cookieName, digestToken, issueSession, revokeSession, roomLifetimeMs } from "../server/session.mts";

const target = databaseTarget();
if (!target.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") {
  throw new Error("Integration fixtures require the disposable loopback database runner");
}
const {db, pool} = connectDatabase();
const paidAt = new Date("2026-11-19T00:00:00Z");
let now = paidAt;
const clock = () => now;
const origin = "http://127.0.0.1:4173";
const server = createAppServer(createRepository(db, clock), origin);

before(async () => {
  const result = await db.execute(sql`select count(*)::int as count from b2c_migration.__drizzle_migrations`);
  const {entries} = JSON.parse(await readFile(new URL("../db/migrations/meta/_journal.json", import.meta.url), "utf8"));
  assert.equal(result.rows[0].count, entries.length, "each migration must be applied once across both runs");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

after(async () => {
  if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

function call(path: string, cookie?: string, body?: unknown, requestOrigin: string | null = origin) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server unavailable");
  return new Promise<{status?: number; cache?: string; referrer?: string; body: Record<string, unknown>}>((resolve, reject) => {
    const req = request({
      hostname: address.address,
      port: address.port,
      method: body === undefined ? "GET" : "PATCH",
      path,
      headers: {
        ...(cookie ? {Cookie: cookie} : {}),
        ...(body === undefined ? {} : {"Content-Type": "application/json"}),
        ...(requestOrigin ? {Origin: requestOrigin} : {}),
      },
    }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({
        status: res.statusCode,
        cache: res.headers["cache-control"],
        referrer: res.headers["referrer-policy"]?.toString(),
        body: JSON.parse(data),
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function fixture(createdAt = paidAt) {
  now = createdAt;
  return db.transaction(async (tx) => {
    const providerTx = "txn_fixture_" + randomUUID();
    const [order] = await tx.insert(orders).values({
      requestKey: randomUUID(), sku: "reconnect", usdCents: 899, priceId: "pri_fixture", providerTx,
      state: "paid", paidAt: createdAt,
    }).returning({id: orders.id});
    const [room] = await tx.insert(rooms).values({
      orderId: order.id, expiresAt: new Date(createdAt.getTime() + roomLifetimeMs),
    }).returning({id: rooms.id});
    const [buyer, partner] = await tx.insert(members).values([
      {roomId: room.id, role: "buyer", locale: "en"},
      {roomId: room.id, role: "partner", locale: "ko"},
    ]).returning({id: members.id});
    const issued = await issueSession(tx, buyer.id, clock);
    const partnerIssued = await issueSession(tx, partner.id, clock);
    assert.match(issued, /^__Host-b2c_session=[\w-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/);
    return {roomId: room.id, buyer: buyer.id, partner: partner.id, orderId: order.id, providerTx,
      cookie: issued.split(";")[0], partnerCookie: partnerIssued.split(";")[0]};
  });
}

function databaseCode(expected: string) {
  return (error: unknown) => error instanceof Error && error.cause instanceof Error &&
    "code" in error.cause && error.cause.code === expected;
}

test("session digest storage and own room or personal card checks", async () => {
  const a = await fixture();
  const b = await fixture();
  const token = a.cookie.slice(cookieName.length + 1);
  const [saved] = await db.select().from(sessions).where(eq(sessions.memberId, a.buyer));
  assert.equal(saved.digest, digestToken(token));
  const path = "/api/b2c/rooms/" + a.roomId;
  assert.equal((await call(path)).status, 401);
  const own = await call(path, a.cookie);
  assert.equal(own.status, 200);
  assert.equal(own.cache, "no-store");
  assert.equal(own.referrer, "no-referrer");
  assert.deepEqual(own.body.member, {role: "buyer", locale: "en", revision: 0});
  assert.equal((await call(path, b.cookie)).status, 404);
  assert.equal((await call(path + "/me", b.cookie, {locale: "ko", revision: 0})).status, 404);
  await db.insert(cards).values({
    roomId: a.roomId, ownerMemberId: a.buyer, kind: "personal", revision: 0,
    payload: {text: "synthetic buyer card"},
  });
  assert.deepEqual((await call("/api/b2c/me/card", a.cookie)).body,
    {revision: 0, payload: {text: "synthetic buyer card"}});
  for (const other of [a.partnerCookie, b.cookie]) {
    const response = await call("/api/b2c/me/card", other);
    assert.equal(response.status, 202);
    assert.deepEqual(response.body, {state: "pending"});
  }
});

test("authenticated locale writes enforce origin, input contract and revision under concurrency", async () => {
  const f = await fixture();
  const path = "/api/b2c/rooms/" + f.roomId + "/me";
  const valid = {locale: "ko", revision: 0};
  assert.equal((await call(path, f.cookie, valid, null)).status, 403);
  assert.equal((await call(path, f.cookie, valid, "https://different.example")).status, 403);
  assert.equal((await call(path, f.cookie, {...valid, memberId: f.partner})).status, 422);
  const writes = await Promise.all([call(path, f.cookie, valid), call(path, f.cookie, valid)]);
  assert.deepEqual(writes.map((x) => x.status).sort(), [200, 409]);
  const [owner] = await db.select().from(members).where(eq(members.id, f.buyer));
  const [partner] = await db.select().from(members).where(eq(members.id, f.partner));
  assert.equal(owner.revision, 1);
  assert.equal(owner.locale, "ko");
  assert.equal(partner.revision, 0);
});

test("runtime admits locale writes only with the pinned, available recovery authority", async () => {
  // Load the Worker entry without importing its Cloudflare deployment wrapper.
  type AuthorityStore = {transaction: (run: (tx: {
    get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void;
  }) => Promise<unknown>) => Promise<unknown>};
  const {handleRecoveryRequest}: {handleRecoveryRequest: (
    storage: AuthorityStore, env: Record<string, string>, request: Request) => Promise<Response>} =
    await import(new URL("../server/recovery-coordinator.mjs", import.meta.url).href);
  const values = new Map<string, unknown>();
  const storage: AuthorityStore = {transaction: run => run({
    get: key => values.get(key), put: (key, value) => { values.set(key, value); },
    delete: key => { values.delete(key); },
  })};
  const lineage = randomUUID();
  const grant = "d".repeat(64);
  const operator = "a".repeat(64);
  const maintainer = "b".repeat(64);
  const verifier = "c".repeat(64);
  const credentials = {RECOVERY_LINEAGE: lineage, RECOVERY_ADMISSION_TOKEN: grant,
    RECOVERY_OPERATOR_TOKEN: operator, RECOVERY_MAINTENANCE_TOKEN: maintainer, RECOVERY_VERIFIER_TOKEN: verifier};
  let available = true;
  const authority = createServer(async (req, res) => {
    if (!available) return res.destroy();
    const response = await handleRecoveryRequest(storage, credentials, new Request(
      "https://authority.example" + req.url, {headers: {Authorization: req.headers.authorization ?? ""}}));
    res.writeHead(response.status, {"Content-Type": "application/json"});
    res.end(await response.text());
  }).listen(0, "127.0.0.1");
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    await once(authority, "listening");
    const address = authority.address();
    assert(address && typeof address !== "string");
    const issue = async (path: string, token: string, operationId: string, input: object) => {
      const response = await handleRecoveryRequest(storage, credentials, new Request("https://authority.example/" + path, {
        method: "POST", headers: {Authorization: "Bearer " + token},
        body: JSON.stringify({lineage, operationId, ...input}),
      }));
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const maintenance = randomUUID();
    const sha256 = "e".repeat(64);
    await issue("acquire", maintainer, maintenance, {generation: 0});
    const {receiptHash} = await issue("publish", maintainer, maintenance,
      {generation: 0, sha256, records: 0, recordTags: [], encryptedLedger: "a".repeat(64)});
    await issue("release", maintainer, maintenance, {});
    const f = await fixture(new Date());
    const env = {...process.env, B2C_ORIGIN: origin, B2C_AI_ENABLED: "false", B2C_PAYMENT_MODE: undefined,
      B2C_RECOVERY_ADMISSION_REQUIRED: "true", B2C_RECOVERY_ADMISSION_ORIGIN: "http://127.0.0.1:" + address.port,
      B2C_RECOVERY_ADMISSION_TOKEN: grant, B2C_RECOVERY_ADMISSION_LINEAGE: lineage,
      B2C_RECOVERY_ADMISSION_GENERATION: "1", B2C_RECOVERY_ADMISSION_RECEIPT: receiptHash};
    assert.throws(() => createRuntime({...env, B2C_RECOVERY_ADMISSION_TOKEN: undefined}), /invalid_recovery_write_admission/);
    assert.throws(() => createRuntime({B2C_ORIGIN: origin, B2C_RECOVERY_ADMISSION_REQUIRED: "tru"}),
      /invalid_recovery_write_admission/);
    runtime = createRuntime(env);
    const handle = createFetchAdapter(runtime.handler);
    const write = async (locale: string, revision: number, from: string | null = origin) => {
      const response = await handle(new Request(origin + "/api/b2c/rooms/" + f.roomId + "/me", {
        method: "PATCH", body: JSON.stringify({locale, revision}),
        headers: {Cookie: f.cookie, "Content-Type": "application/json", "X-Forwarded-Origin": origin,
          ...(from === null ? {} : {Origin: from})},
      }));
      return {status: response.status, body: await response.json()};
    };
    const row = () => db.select({locale: members.locale, revision: members.revision})
      .from(members).where(eq(members.id, f.buyer));
    assert.equal((await write("ko", 0)).status, 200);
    assert.deepEqual(await row(), [{locale: "ko", revision: 1}]);
    const restore = randomUUID();
    const checkpoint = {generation: 1, sha256, receiptHash};
    await issue("acquire", operator, restore, checkpoint);
    assert.deepEqual(await write("en", 1), {status: 503, body: {error: "recovery_write_paused"}});
    available = false;
    assert.deepEqual(await write("en", 1), {status: 503, body: {error: "recovery_authority_unavailable"}});
    assert.equal((await handle(new Request(origin + "/api/b2c/rooms/" + f.roomId,
      {headers: {Cookie: f.cookie}}))).status, 200);
    for (const rejected of [null, "null", "https://wrong.example", origin + "/"]) {
      assert.deepEqual(await write("en", 1, rejected), {status: 403, body: {error: "origin"}});
    }
    assert.deepEqual(await row(), [{locale: "ko", revision: 1}]);
    available = true;
    for (const [expectedPhase, phase] of [["locked", "restoring"], ["restoring", "replaying"],
      ["replaying", "verifying"], ["verifying", "verified"]]) {
      await issue("transition", phase === "verified" ? verifier : operator, restore, {...checkpoint, expectedPhase, phase});
    }
    assert.deepEqual(await write("en", 1), {status: 503, body: {error: "recovery_write_paused"}});
    await issue("release", verifier, restore, {disposition: "verified"});
    credentials.RECOVERY_ADMISSION_TOKEN = "f".repeat(64);
    assert.deepEqual(await write("en", 1), {status: 503, body: {error: "recovery_authority_unavailable"}});
    credentials.RECOVERY_ADMISSION_TOKEN = grant;
    assert.equal((await write("en", 1)).status, 200);
    assert.deepEqual(await row(), [{locale: "en", revision: 2}]);
    const next = randomUUID();
    await issue("acquire", maintainer, next, {generation: 1, receiptHash});
    const updated = await issue("publish", maintainer, next,
      {generation: 1, sha256, records: 0, recordTags: [], encryptedLedger: "a".repeat(64)});
    await issue("release", maintainer, next, {});
    assert.deepEqual(await write("ko", 2), {status: 503, body: {error: "recovery_authority_unavailable"}});
    await runtime.pool.end();
    runtime = undefined;
    runtime = createRuntime({...env, B2C_RECOVERY_ADMISSION_GENERATION: "2",
      B2C_RECOVERY_ADMISSION_RECEIPT: updated.receiptHash});
    const resumed = await createFetchAdapter(runtime.handler)(new Request(origin + "/api/b2c/rooms/" + f.roomId + "/me", {
      method: "PATCH", body: JSON.stringify({locale: "ko", revision: 2}),
      headers: {Cookie: f.cookie, "Content-Type": "application/json", Origin: origin},
    }));
    assert.equal(resumed.status, 200);
    assert.deepEqual(await row(), [{locale: "ko", revision: 3}]);
  } finally {
    authority.closeAllConnections();
    await new Promise<void>(resolve => authority.close(() => resolve()));
    await runtime?.pool.end();
  }
});

test("shutdown drains an admitted locale write and a detached request that still needs the pool", {timeout: 15_000}, async () => {
  const f = await fixture(new Date());
  const lineage = randomUUID();
  const receiptHash = "a".repeat(64);
  const startupSweep = new AbortController();
  const admittedLanding = new AbortController();
  const release = new AbortController();
  let admissions = 0;
  const authority = createServer((_req, res) => {
    const allow = () => res.writeHead(200, {"Content-Type": "application/json"})
      .end(JSON.stringify({lineage, generation: 1, receiptHash}));
    if (!startupSweep.signal.aborted) {
      allow();
      startupSweep.abort();
      return;
    }
    if (admittedLanding.signal.aborted) {
      res.writeHead(409, {"Content-Type": "application/json"}).end('{"error":"recovery_write_paused"}');
      return;
    }
    if (++admissions === 1) {
      allow();
      return;
    }
    release.signal.addEventListener("abort", allow, {once: true});
    admittedLanding.abort();
  }).listen(0, "127.0.0.1");
  await once(authority, "listening");
  const address = authority.address();
  assert(address && typeof address !== "string");
  const portProbe = createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const appAddress = portProbe.address();
  assert(appAddress && typeof appAddress !== "string");
  await new Promise<void>(resolve => portProbe.close(() => resolve()));
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server/start.mts", import.meta.url))], {
    env: {...process.env, PORT: String(appAddress.port), B2C_BIND_HOST: "127.0.0.1", B2C_ORIGIN: origin,
      B2C_PAYMENT_MODE: undefined, B2C_AI_ENABLED: "false", B2C_RECOVERY_ADMISSION_REQUIRED: "true",
      B2C_RECOVERY_ADMISSION_ORIGIN: "http://127.0.0.1:" + address.port,
      B2C_RECOVERY_ADMISSION_TOKEN: "b".repeat(64), B2C_RECOVERY_ADMISSION_LINEAGE: lineage,
      B2C_RECOVERY_ADMISSION_GENERATION: "1", B2C_RECOVERY_ADMISSION_RECEIPT: receiptHash},
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exit = once(child, "exit");
  const blocker = await pool.connect();
  try {
    assert.match(String((await once(child.stdout, "data", {signal: AbortSignal.timeout(5_000)}))[0]), /b2c_server_listening/);
    if (!startupSweep.signal.aborted) await once(startupSweep.signal, "abort", {signal: AbortSignal.timeout(2_000)});
    await blocker.query("begin");
    await blocker.query("select 1 from b2c.orders where id = $1 for update", [f.orderId]);
    const req = request({hostname: appAddress.address, port: appAddress.port, method: "PATCH",
      path: "/api/b2c/rooms/" + f.roomId + "/me", headers: {Cookie: f.cookie, Origin: origin,
        "Content-Type": "application/json"}});
    req.on("error", () => {});
    req.end(JSON.stringify({locale: "ko", revision: 0}));
    const waitingBy = AbortSignal.timeout(2_000);
    for (;;) {
      await blocker.query("select pg_stat_clear_snapshot()");
      const {rows: [state]} = await blocker.query<{waiting: boolean}>(`
        select exists (select 1 from pg_stat_activity
          where datname = current_database() and pg_backend_pid() = any(pg_blocking_pids(pid))) as waiting
      `);
      if (state.waiting) break;
      assert.equal(waitingBy.aborted, false, "locale write did not reach the blocked order row");
      await delay(15);
    }
    const sampleViews = () => db.$count(funnelEvents, eq(funnelEvents.event, "sample_view"));
    const viewsBefore = await sampleViews();
    const landing = request({hostname: appAddress.address, port: appAddress.port, path: "/?sample=1"});
    landing.on("error", () => {});
    landing.end();
    if (!admittedLanding.signal.aborted) await once(admittedLanding.signal, "abort", {signal: AbortSignal.timeout(2_000)});
    assert.equal(child.kill("SIGTERM"), true);
    await Promise.all([req, landing].map(socket => new Promise<void>(resolve => {
      socket.once("close", resolve);
      socket.destroy();
    })));
    const stopBy = AbortSignal.timeout(1_000);
    for (;;) {
      const health = await fetch("http://127.0.0.1:" + appAddress.port + "/healthz",
        {signal: AbortSignal.timeout(150)}).catch(() => null);
      if (health === null || health.status === 503) break;
      assert.equal(stopBy.aborted, false, "app ingress did not close on SIGTERM");
      await delay(15);
    }
    release.abort();
    await blocker.query("rollback");
    assert.deepEqual(await exit, [0, null]);
    const [saved] = await db.select().from(members).where(eq(members.id, f.buyer));
    assert.deepEqual({locale: saved.locale, revision: saved.revision}, {locale: "ko", revision: 1});
    assert.equal(await sampleViews(), viewsBefore + 1);
  } finally {
    release.abort();
    await blocker.query("rollback").finally(() => blocker.release());
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
    authority.closeAllConnections();
    await new Promise<void>(resolve => authority.close(() => resolve()));
  }
});

test("invalidated sessions, members and entitlements stop reads and writes", async () => {
  const f = await fixture();
  const path = "/api/b2c/rooms/" + f.roomId;
  const token = f.cookie.slice(cookieName.length + 1);
  const digest = digestToken(token);
  await db.transaction((tx) => revokeSession(tx, digest, now));
  assert.equal((await call(path, f.cookie)).status, 401);
  assert.equal((await call(path + "/me", f.cookie, {locale: "ko", revision: 0})).status, 401);
  await db.update(members).set({revokedAt: now}).where(eq(members.id, f.partner));
  assert.equal((await call(path, f.partnerCookie)).status, 401);

  const g = await fixture();
  const secondPath = "/api/b2c/rooms/" + g.roomId;
  await db.update(rooms).set({revokedAt: now}).where(eq(rooms.id, g.roomId));
  assert.equal((await call(secondPath, g.cookie)).status, 410);
  assert.equal((await call(secondPath + "/me", g.cookie, {locale: "ko", revision: 0})).status, 410);
  await db.update(rooms).set({revokedAt: null}).where(eq(rooms.id, g.roomId));
  await db.update(orders).set({state: "refunded"}).where(eq(orders.id, g.orderId));
  assert.equal((await call("/api/b2c/me/card", g.cookie)).status, 410);
  await assert.rejects(db.transaction((tx) => issueSession(tx, g.buyer, clock)), /Inactive B2C membership/);
});

test("14-day boundary applies even if the persisted room expiration is later", async () => {
  const f = await fixture();
  const path = "/api/b2c/rooms/" + f.roomId;
  await db.update(rooms).set({expiresAt: new Date(paidAt.getTime() + 2 * roomLifetimeMs)}).where(eq(rooms.id, f.roomId));
  now = new Date(paidAt.getTime() + roomLifetimeMs - 1);
  assert.equal((await call(path, f.cookie)).status, 200);
  now = new Date(now.getTime() + 1);
  assert.equal((await call(path, f.cookie)).status, 410);
  assert.equal((await call(path + "/me", f.cookie, {locale: "ko", revision: 0})).status, 410);
  now = new Date(paidAt.getTime() + 15 * 24 * 60 * 60 * 1_000);
  assert.equal((await call(path, f.cookie)).status, 401);
});

test("PostgreSQL enforces room references and collapses duplicate events and active invites", async () => {
  const a = await fixture();
  const b = await fixture();
  const event = {id: "evt_fixture_" + randomUUID(), type: "transaction.completed",
    providerTx: a.providerTx, orderId: a.orderId, occurredAt: now};
  const inserts = await Promise.allSettled([
    db.insert(paymentEvents).values(event), db.insert(paymentEvents).values(event),
  ]);
  assert.equal(inserts.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(inserts.filter((r) => r.status === "rejected" && databaseCode("23505")(r.reason)).length, 1);
  await db.insert(invites).values({digest: digestToken("first fixture invite"), roomId: a.roomId, expiresAt: now});
  await assert.rejects(db.insert(invites).values({
    digest: digestToken("second fixture invite"), roomId: a.roomId, expiresAt: now,
  }), databaseCode("23505"));
  const [round] = await db.insert(rounds).values({
    roomId: a.roomId, deadline: now, slots: [{id: "s1", startsAt: now.toISOString(), endsAt: now.toISOString()}],
  }).returning({id: rounds.id});
  await assert.rejects(db.insert(submissions).values({
    roomId: a.roomId, roundId: round.id, memberId: b.buyer, tuples: [],
  }), databaseCode("23503"));
  await assert.rejects(db.insert(cards).values({
    roomId: a.roomId, ownerMemberId: b.buyer, kind: "personal", revision: 0, payload: {},
  }), databaseCode("23503"));
});
