// Disposable PG only. Exercises real worker processes and a loopback app,
// never provider supervision, live payments, external alerts or image rollback.
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {randomBytes, randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtemp, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import test from "node:test";
import {connectDatabase, databaseTarget} from "../db/client.mts";
import {loadPaymentConfig} from "../server/payment-config.mts";
import {sku} from "../server/payment-provider.mts";
import {createPayments, purchaseCookie, purchaseToken} from "../server/payments.mts";
import {createRuntime} from "../server/runtime.mts";
import {digestToken} from "../server/session.mts";

if (process.env.B2C_DB_FIXTURES !== "disposable-loopback" || !databaseTarget().local) {
  throw new Error("disposable_loopback_required");
}
const args = ["scripts/payment-jobs.mts", "--watch"];

test("missing write approval stops the real watch process once with exit 78", () => {
  const result = spawnSync(process.execPath, args, {
    env: {B2C_PAYMENT_MODE: "sandbox"}, encoding: "utf8", timeout: 20_000,
  });
  assert.equal(result.status, 78);
  assert.deepEqual(JSON.parse(result.stdout), {
    layer: "sandbox_payment_jobs", status: "BLOCKED", reason: "missing_B2C_SANDBOX_WRITE_CONFIRM",
  });
  assert.deepEqual(JSON.parse(result.stderr), {alert: "payment_worker_failed", failures: 1, exit: 78});
});

function settings() {
  return {
    B2C_DATABASE_URL: databaseTarget().value, B2C_DB_FIXTURES: "disposable-loopback",
    B2C_AI_ENABLED: "false", B2C_PAYMENT_MODE: "sandbox", B2C_ORIGIN: "https://fixture.example.test",
    B2C_PAYMENT_TOKEN_KEY: randomBytes(32).toString("hex"),
    B2C_POLAR_ACCESS_TOKEN: "polar_oat_fixture", B2C_POLAR_WEBHOOK_SECRET: "fixture-signing-only-value",
    B2C_POLAR_ORGANIZATION_ID: randomUUID(), B2C_POLAR_PRODUCT_ID: randomUUID(),
  };
}

// Each supervisor uses a fresh product with no transactions to reconcile.
async function tick(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, {env, stdio: ["ignore", "pipe", "pipe"]});
  const closed = once(child, "close");
  const lines = createInterface({input: child.stdout});
  let warnings = false;
  child.stderr.on("data", () => { warnings = true; });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30_000);
  try {
    const [line] = await once(lines, "line", {signal: AbortSignal.timeout(20_000)});
    const record = JSON.parse(line);
    assert.equal(record.layer, "sandbox_payment_jobs");
    assert.equal(record.status, "PASS");
    assert.equal(record.finished, 0);
  } finally {
    lines.close();
    child.kill("SIGTERM");
    const [code] = await closed;
    clearTimeout(timeout);
    assert.equal(code, 0);
    assert.equal(warnings, false);
  }
  assert.ok(child.pid);
  return child.pid;
}

test("stopped loopback watcher can be replaced and complete a fresh PG tick", async () => {
  const dir = await mkdtemp(join(tmpdir(), "b2c-empty-worker-"));
  try {
    const env = {...settings(), B2C_LOCAL_MAIL_SINK: dir, B2C_SANDBOX_WRITE_CONFIRM: "reconcile-b2c-sandbox"};
    const first = await tick(env);
    assert.notEqual(await tick(env), first);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("paused Sandbox HTTP preserves paid claims and an existing card without creating orders", async t => {
  const env = settings();
  const {db, pool} = connectDatabase(env);
  t.after(() => pool.end());
  // Only the seeding adapter gets fixture methods. The restarted app reads
  // its own Sandbox config, including the pause, and receives no test hooks.
  const {provider, tokenKey, origin} = loadPaymentConfig(env);
  const payments = createPayments(db, provider, tokenKey, origin);
  const txId = randomUUID();
  const value = purchaseToken();
  const proof = purchaseCookie(value).split(";")[0];
  const row = (id: string) => ({
    id: txId, orderId: id, priceId: provider.priceId, quantity: 1, currency: "USD",
    unitSubtotal: "899", status: "draft", customerId: null, paidAt: null,
  });
  Object.assign(provider, {
    validateCatalog: async () => {},
    createTransaction: async (order: {id: string}) => row(order.id),
  });
  const order = await payments.createOrder(randomUUID(), digestToken(value), "ko");
  await payments.ingest({id: randomUUID(), type: "transaction.completed", occurredAt: new Date(),
    payment: {...row(order.id), status: "completed", paidAt: new Date(), customerId: randomUUID(),
      settlementEmail: "fixture@example.invalid"}});
  const count = async () => (await pool.query(
    "select count(*)::int as n from b2c.orders where price_id = $1", [provider.priceId])).rows[0].n;
  assert.equal(await count(), 1);

  async function serve() {
    const runtime = createRuntime({...env, B2C_SANDBOX_CHECKOUT_PAUSED: "true"});
    const server = createServer(runtime.handler);
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await runtime.pool.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return (route: string, cookie: string, body?: object) =>
      fetch("http://127.0.0.1:" + address.port + "/api/b2c/" + route, {
        method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: {cookie, origin, "content-type": "application/json", "idempotency-key": randomUUID()},
        body: body && JSON.stringify(body),
      });
  }
  const call = await serve();
  const rejected = await call("orders", proof, {sku, locale: "ko"});
  assert.equal(rejected.status, 503);
  assert.deepEqual(await rejected.json(), {error: "checkout_paused"});
  const claim = await call("orders/claim", proof, {orderId: order.id});
  assert.equal(claim.status, 200);
  const cookie = claim.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const queued = await call("me/card/input", cookie, {
    event: "meeting", request: "reschedule", concession: "later", waitHours: 2,
    tone: "warm", locale: "ko", timeZone: "Asia/Seoul", stopContact: false,
  });
  assert.equal(queued.status, 202);
  const before = await call("me/card", cookie);
  assert.equal(before.status, 200);
  const second = await serve();
  const after = await second("me/card", cookie);
  assert.equal(after.status, 200);
  assert.deepEqual(await after.json(), await before.json());
  assert.equal(await count(), 1);
});
