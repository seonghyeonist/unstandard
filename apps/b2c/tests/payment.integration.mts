import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { connectDatabase, databaseTarget, type Database } from "../db/client.mts";
import { aiReports, aiReservations, cards, funnelEvents, jobs, members, orders, paymentEvents, recoveryTokens, rooms, sessions } from "../db/schema.mts";
import { createAppHandler, createAppServer } from "../server/http.mts";
import { createPaymentHandler } from "../server/payment-http.mts";
import { signFixture, sku, SyntheticPaymentProvider, type Adjustment, type PaymentEvent } from "../server/payment-provider.mts";
import { createFunnelRecorder } from "../server/funnel.mts";
import { createAiLeaseStore } from "../server/ai-lease-store.mts";
import { aiModels, aiPrompt, aiSchema } from "../server/ai-contract.mts";
import { syntheticAiProvider } from "../server/ai-provider.mts";
import { processAiLease } from "../server/ai-worker.mts";
import { productRate } from "../server/product-rate.mts";
import { createRuntime } from "../server/runtime.mts";
import { purgeExpiredRelationships } from "../server/relationship-retention.mts";
import { runPersonalCardJobs } from "../server/personal-card-worker.mts";
import { generatePersonalCard } from "../server/personal-card.mts";
import { runPaymentJobs } from "../server/payment-worker.mts";
import { createPayments, type MailSink } from "../server/payments.mts";
import { createRepository } from "../server/repository.mts";

if (!databaseTarget().local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") {
  throw new Error("Payment integration tests require the disposable loopback runner");
}
const { db, pool } = connectDatabase();
const secret = "synthetic fixture signature key";
const platform = "/webhooks/polar";
const card = "/me/card";
const path = "/api/b2c";

class BrowserCheckoutFixture extends SyntheticPaymentProvider {
  override async createTransaction(order: Parameters<SyntheticPaymentProvider["createTransaction"]>[0]) {
    const transaction = await super.createTransaction(order);
    return {...transaction, checkoutUrl: "https://checkout.example.test/fixture"};
  }
}

let fixtureNetwork = 1;
function fixture(startTime = new Date("2026-11-20T00:00:00Z")) {
  let now = startTime;
  const clock = () => now;
  const provider = new BrowserCheckoutFixture(secret, clock);
  const payment = createPayments(db, provider, "synthetic token key", "http://localhost", clock);
  return { provider, payment, clock, advance: (minutes: number) => { now = new Date(+now + minutes * 60_000); } };
}

const servers = new Set<ReturnType<typeof createAppServer>>();
before(async () => {
  // A deferred constraint trigger turns the fixture's selected event into a real commit-time error.
  await db.execute(sql`
    create function b2c.fixture_fail_event_commit() returns trigger language plpgsql as $$
    begin
      if NEW.event_id like 'commit-fault-%' then raise exception 'fixture_commit_failure'; end if;
      return NEW;
    end;
    $$;
    create constraint trigger fixture_commit_fault after insert on b2c.payment_events
      deferrable initially deferred for each row execute function b2c.fixture_fail_event_commit();
  `);
});
after(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await pool.end();
});

async function app(f: ReturnType<typeof fixture>, payment = f.payment, fixedIp = false) {
  const origin = "http://localhost";
  const server = createAppServer(createRepository(db, f.clock), origin, {
    payment: createPaymentHandler(payment, origin,
      (req) => fixedIp ? "127.0.0.1" : req.headers["x-test-ip"]?.toString(),
      (orderId) => createFunnelRecorder(db, "synthetic")("checkout_open", orderId)),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.add(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server unavailable");
  const { port } = address;
  let ip = 1;
  const subnet = fixtureNetwork++;
  async function call(route: string, value?: unknown, options: { cookie?: string; origin?: string; signature?: string;
    key?: string; raw?: string; ip?: string } = {}) {
    const reply = await fetch(`http://127.0.0.1:${port}${path}${route}`, {
      method: value === undefined && options.raw === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json", Origin: options.origin ?? origin,
        "X-Test-IP": options.ip ?? `127.0.${subnet}.${ip++}`,
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.key ? { "Idempotency-Key": options.key } : {}),
        ...(options.signature ? { "Webhook-Signature": options.signature, "Webhook-Id": "test", "Webhook-Timestamp": "123" } : {}),
      },
      body: options.raw ?? (value === undefined ? undefined : JSON.stringify(value)),
    });
    return { status: reply.status, body: await reply.json(), cookie: reply.headers.get("set-cookie")?.split(";")[0],
      headers: reply.headers };
  }
  async function browser() {
    const boot = await call("/purchase-proof", {});
    assert.equal(boot.status, 200);
    assert.ok(boot.cookie);
    return boot.cookie;
  }
  async function order(cookie?: string, key = randomUUID()) {
    const proof = cookie ?? await browser();
    const result = await call("/orders", { sku, locale: "ko" }, { cookie: proof, key });
    assert.equal(result.status, 201);
    const { orderId, transactionId } = result.body;
    return { orderId: String(orderId), transactionId: String(transactionId), proof, key };
  }
  function postEvent(event: PaymentEvent, rawSignature?: string) {
    const raw = JSON.stringify(event);
    return call(platform, undefined, { raw, signature: rawSignature ?? signFixture(raw, secret, f.clock()) });
  }
  async function completed(orderId: string, transactionId: string) {
    const customerId = randomUUID();
    f.provider.emails.set(customerId, `${customerId}@example.test`);
    const payment = { ...await f.provider.getTransaction(transactionId), orderId, customerId,
      paidAt: f.clock(), status: "completed" };
    f.provider.transactions.set(transactionId, payment);
    return { id: randomUUID(), type: "transaction.completed", occurredAt: f.clock(), payment };
  }
  return { call, browser, order, postEvent, completed };
}

function adjustment(f: ReturnType<typeof fixture>, transactionId: string, override: Partial<Adjustment> = {}) {
  return { id: randomUUID(), type: "adjustment.updated", occurredAt: f.clock(),
    adjustment: { transactionId, action: "refund", status: "approved", type: "full", currency: "USD", ...override } };
}

test("order ownership, idempotency, concurrent checkout and claim, exact 14-day room", async () => {
  const f = fixture();
  const api = await app(f);
  const proof = await api.browser();
  const key = randomUUID();
  const body = { sku, locale: "ko" };
  assert.equal((await api.call("/orders", { ...body, amount: 1 }, { cookie: proof, key })).status, 422);
  const attempts = await Promise.all(Array.from({ length: 5 }, () => api.call("/orders", body, { cookie: proof, key })));
  assert.equal(attempts.filter((result) => result.status === 201).length, 1);
  assert.ok(attempts.every((result) => [201, 202, 200].includes(result.status)));
  assert.equal(f.provider.transactions.size, 1);
  const { orderId, transactionId } = attempts.find((result) => result.status === 201)?.body;
  assert.equal((await api.call("/orders", body, { cookie: await api.browser(), key })).status, 404);
  assert.equal((await api.call("/orders/claim", { orderId }, { cookie: proof })).status, 202);
  assert.equal((await api.call(card, undefined, { cookie: proof })).status, 401);

  const rotated = await api.call("/purchase-proof/rotate", {}, { cookie: proof });
  assert.equal(rotated.status, 200);
  assert.ok(rotated.cookie);
  assert.equal((await api.call("/orders/claim", { orderId }, { cookie: proof })).status, 404);
  assert.equal((await api.call("/orders/claim", { orderId }, { cookie: rotated.cookie })).status, 202);
  const event = await api.completed(orderId, transactionId);
  const deliveries = await Promise.all(Array.from({ length: 6 }, () => api.postEvent(event)));
  assert.ok(deliveries.every((result) => result.status === 200));
  assert.equal((await db.select().from(paymentEvents).where(eq(paymentEvents.orderId, orderId))).length, 1);
  assert.equal((await db.select().from(jobs).where(eq(jobs.orderId, orderId))).filter((job) => job.kind === "personal_card").length, 1);
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, orderId));
  assert.equal(+room.expiresAt - +event.payment.paidAt, 14 * 86_400_000);
  assert.equal((await api.call("/orders/claim", { orderId }, { cookie: await api.browser() })).status, 404);
  const claims = await Promise.all(Array.from({ length: 4 }, () => api.call("/orders/claim", { orderId }, { cookie: rotated.cookie })));
  assert.deepEqual(claims.map((result) => result.status).sort(), [200, 404, 404, 404]);
  const [buyer] = await db.select().from(members).where(eq(members.roomId, room.id));
  assert.equal((await db.select().from(sessions).where(eq(sessions.memberId, buyer.id))).length, 1);
  const session = claims.find((result) => result.status === 200)?.cookie;
  const ready = await api.call(card, undefined, { cookie: session });
  assert.equal(ready.status, 202);
  assert.equal(ready.headers.get("cache-control"), "no-store");
  assert.equal(ready.headers.get("referrer-policy"), "no-referrer");
  f.advance(14 * 24 * 60);
  assert.equal((await api.call(card, undefined, { cookie: session })).status, 410);
});

test("defensive checks reject missing/stale signature, another order, changed line items and invalid Origin", async () => {
  const f = fixture();
  const api = await app(f);
  const a = await api.order();
  const b = await api.order();
  const event = await api.completed(a.orderId, a.transactionId);
  assert.equal((await api.call(platform, event)).status, 401);
  const original = JSON.stringify(event);
  assert.equal((await api.call(platform, undefined, { raw: original,
    signature: signFixture(original, secret, new Date(+f.clock() - 60_000)) })).status, 401);
  assert.equal((await api.postEvent(event, signFixture(original, "unrecognized fixture secret", f.clock()))).status, 401);
  assert.equal((await api.call(platform, undefined, { raw: original + " ", signature: signFixture(original, secret, f.clock()) })).status, 401);
  const variants = [{ id: b.transactionId }, { priceId: "other" }, { quantity: 2 }, { currency: "EUR" }, { unitSubtotal: "898" }];
  for (const variant of variants) {
    assert.equal((await api.postEvent({ ...event, payment: { ...event.payment, ...variant } })).status, 422);
  }
  assert.equal((await api.call("/orders/claim", { orderId: a.orderId }, { cookie: a.proof, origin: "https://example.test" })).status, 403);
  assert.equal((await api.call("/orders/claim", { orderId: a.orderId }, { cookie: a.proof })).status, 202);
  assert.equal((await db.select().from(paymentEvents).where(eq(paymentEvents.orderId, a.orderId))).length, 0);
});

test("refund first stays revoked, partial refund is reviewed, disputes and refunds revoke issued sessions", async () => {
  const f = fixture();
  const api = await app(f);
  const first = await api.order();
  const complete = await api.completed(first.orderId, first.transactionId);
  assert.equal((await api.postEvent(adjustment(f, first.transactionId))).status, 200);
  assert.equal((await api.postEvent(complete)).status, 200);
  assert.equal((await db.select().from(rooms).where(eq(rooms.orderId, first.orderId))).length, 0);

  for (const action of ["refund", "chargeback"]) {
    const current = await api.order();
    const event = await api.completed(current.orderId, current.transactionId);
    assert.equal((await api.postEvent(event)).status, 200);
    const session = await api.call("/orders/claim", { orderId: current.orderId }, { cookie: current.proof });
    assert.equal(session.status, 200);
    assert.equal((await api.postEvent(adjustment(f, current.transactionId, { type: "partial" }))).status, 200);
    assert.equal((await db.select().from(orders).where(eq(orders.id, current.orderId)))[0].paymentReview, "partial_refund");
    assert.equal((await api.call(card, undefined, { cookie: session.cookie })).status, 202);
    assert.equal((await api.postEvent(adjustment(f, current.transactionId, { action }))).status, 200);
    assert.equal((await api.postEvent({ ...event, id: randomUUID() })).status, 200);
    assert.equal((await api.call(card, undefined, { cookie: session.cookie })).status, 410);
  }
});

test("commit failure rolls back ledger and access, then the same event can be retried", async () => {
  const f = fixture();
  const api = await app(f);
  const order = await api.order();
  const event = { ...await api.completed(order.orderId, order.transactionId), id: "commit-fault-" + randomUUID() };
  assert.equal((await api.postEvent(event)).status, 503);
  assert.equal((await db.select().from(paymentEvents).where(eq(paymentEvents.id, event.id))).length, 0);
  assert.equal((await db.select().from(rooms).where(eq(rooms.orderId, order.orderId))).length, 0);
  assert.equal((await db.select().from(jobs).where(eq(jobs.orderId, order.orderId))).length, 0);
  await db.execute(sql`drop trigger fixture_commit_fault on b2c.payment_events`);
  assert.equal((await api.postEvent(event)).status, 200);
  assert.equal((await db.select().from(rooms).where(eq(rooms.orderId, order.orderId))).length, 1);
});

test("recovery is generic, digest-only, expiring, revocable and consumed once under concurrency", async () => {
  const f = fixture();
  const api = await app(f);
  const order = await api.order();
  const event = await api.completed(order.orderId, order.transactionId);
  assert.equal((await api.postEvent(event)).status, 200);
  const outbox = new Map<string, string>();
  const sink: MailSink = async (message) => { outbox.set(message.id, message.url); };
  await f.payment.indexEmail(order.orderId);
  const email = await f.provider.getCustomerEmail(event.payment.customerId);
  async function requestLink() {
    const result = await api.call("/recovery/request", { email });
    assert.equal(result.status, 202);
    assert.deepEqual(result.body, (await api.call("/recovery/request", { email: `${randomUUID()}@example.test` })).body);
    // Exercise lease and idempotency for the specific fixture's queued recovery messages.
    const queued = (await db.select().from(recoveryTokens).where(eq(recoveryTokens.orderId, order.orderId))).at(-1);
    assert.ok(queued);
    await f.payment.sendRecovery(order.orderId, queued.id, sink);
    const url = outbox.get(queued.id);
    assert.ok(url);
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
    assert.ok(token);
    assert.notEqual(queued.digest, token);
    return token;
  }
  const expired = await requestLink();
  f.advance(15);
  assert.equal((await api.call("/recovery/claim", { token: expired })).status, 404);
  const token = await requestLink();
  const attempts = await Promise.all(Array.from({ length: 3 }, () => api.call("/recovery/claim", { token })));
  assert.deepEqual(attempts.map((result) => result.status).sort(), [200, 404, 404]);
  const cookie = attempts.find((result) => result.status === 200)?.cookie;
  assert.equal((await api.call(card, undefined, { cookie })).status, 202);
  const revoked = await requestLink();
  assert.equal((await api.postEvent(adjustment(f, order.transactionId))).status, 200);
  assert.equal((await api.call("/recovery/claim", { token: revoked })).status, 404);
  assert.equal((await api.call(card, undefined, { cookie })).status, 410);
});

test("reconciliation recovers an ambiguous create and observed adjustments; lease failures are bounded", async () => {
  const f = fixture();
  const api = await app(f);
  const proof = await api.browser();
  const key = randomUUID();
  const original = f.provider.createTransaction.bind(f.provider);
  f.provider.createTransaction = async (reference) => { await original(reference); throw new Error("synthetic upstream timeout"); };
  assert.equal((await api.call("/orders", { sku, locale: "en" }, { cookie: proof, key })).status, 503);
  const pending = await api.call("/orders", { sku, locale: "en" }, { cookie: proof, key });
  assert.equal(pending.status, 202);
  assert.equal(f.provider.transactions.size, 1);
  const transactionId = [...f.provider.transactions.keys()][0];
  const event = await api.completed(pending.body.orderId, transactionId);
  f.provider.adjustments.set(transactionId, [adjustment(f, transactionId).adjustment]);
  f.advance(5);
  await f.payment.reconcile(pending.body.orderId);
  const [order] = await db.select().from(orders).where(eq(orders.id, pending.body.orderId));
  assert.equal(order.providerTx, transactionId);
  assert.equal(order.state, "refunded");
  assert.equal((await api.postEvent(event)).status, 200);
  assert.equal((await db.select().from(rooms).where(eq(rooms.orderId, order.id))).length, 0);

  f.provider.createTransaction = original;
  const retry = await api.order();
  f.advance(5);
  const ready = await api.completed(retry.orderId, retry.transactionId);
  const get = f.provider.getTransaction.bind(f.provider);
  f.provider.getTransaction = async () => { throw new Error("synthetic read failure"); };
  const noMail: MailSink = async () => {};
  await Promise.all([runPaymentJobs(db, f.payment, noMail), runPaymentJobs(db, f.payment, noMail)]);
  const retryJob = async () => (await db.select().from(jobs).where(eq(jobs.orderId, retry.orderId)))
    .find((job) => job.kind === "reconcile_payment");
  assert.equal((await retryJob())?.attempts, 1);
  f.advance(5);
  f.provider.getTransaction = get;
  await runPaymentJobs(db, f.payment, noMail);
  assert.equal((await retryJob())?.attempts, 2);
  assert.ok((await retryJob())?.finishedAt);
  assert.equal((await db.select().from(orders).where(eq(orders.id, retry.orderId)))[0].state, "paid");
  assert.ok(ready.payment.paidAt);
});

test("rate limit storage failure fails closed before any order attempt", async () => {
  const f = fixture();
  const failingDb = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "insert") return () => { throw new Error("synthetic storage fault"); };
      return Reflect.get(target, property, receiver);
    },
  }) as Database;
  const api = await app(f, createPayments(failingDb, f.provider, "fixture", "http://localhost", f.clock), true);
  assert.equal((await api.call("/purchase-proof", {})).status, 503);
  assert.equal(f.provider.transactions.size, 0);
});

const cardInput = {
  event: "통화 중 대화를 멈췄다", request: "내일 오전 중 시간을 정하기", concession: "오늘 통화 생략",
  locale: "ko", tone: "warm", timeZone: "Asia/Seoul", waitHours: 12, stopContact: false,
};

async function cardPurchase(startTime?: Date) {
  const f = fixture(startTime);
  const api = await app(f);
  const purchase = await api.order();
  assert.equal((await api.call(card + "/input", cardInput, {cookie: purchase.proof})).status, 401);
  assert.equal((await api.postEvent(await api.completed(purchase.orderId, purchase.transactionId))).status, 200);
  const {cookie} = await api.call("/orders/claim", {orderId: purchase.orderId}, {cookie: purchase.proof});
  assert.ok(cookie);
  return {f, api, cookie, ...purchase};
}

test("solo card input requires verified buyer, never issues access, and concurrent jobs write one card", async () => {
  const {f, api, cookie, orderId, transactionId} = await cardPurchase();
  assert.deepEqual((await api.call(card, undefined, {cookie})).body, {state: "input_required"});
  assert.equal((await api.call("/test/paid", {}, {cookie})).status, 404);
  assert.equal((await api.call(card + "/input", cardInput, {cookie, origin: "https://other.example"})).status, 403);
  assert.equal((await api.call(card + "/input", {...cardInput, waitHours: 73}, {cookie})).status, 422);
  const writes = await Promise.all(Array.from({length: 4}, () => api.call(card + "/input", cardInput, {cookie})));
  assert.deepEqual(writes.map((r) => r.status).sort(), [202, 409, 409, 409]);
  assert.deepEqual((await api.call(card, undefined, {cookie})).body, {state: "pending"});
  await Promise.all([runPersonalCardJobs(db, f.clock), runPersonalCardJobs(db, f.clock)]);
  const ownCard = await api.call(card, undefined, {cookie});
  assert.equal(ownCard.status, 200);
  assert.equal(ownCard.body.payload.locale, "ko");
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, orderId));
  assert.equal((await db.select().from(cards).where(eq(cards.roomId, room.id))).length, 1);
  const other = await cardPurchase();
  assert.equal((await other.api.call(card, undefined, {cookie: other.cookie})).status, 202);
  assert.equal((await api.postEvent(adjustment(f, transactionId))).status, 200);
  assert.equal((await api.call(card, undefined, {cookie})).status, 410);
});

test("refund during render fences persistence and clears the job's relationship input", async () => {
  const {f, api, cookie, orderId, transactionId} = await cardPurchase();
  assert.equal((await api.call(card + "/input", cardInput, {cookie})).status, 202);
  let generated = 0;
  await runPersonalCardJobs(db, f.clock, 10, async (input, stamp) => {
    generated++;
    assert.equal((await api.postEvent(adjustment(f, transactionId))).status, 200);
    return generatePersonalCard(input, stamp);
  });
  assert.equal(generated, 1);
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, orderId));
  assert.equal((await db.select().from(cards).where(eq(cards.roomId, room.id))).length, 0);
  const [job] = (await db.select().from(jobs).where(eq(jobs.orderId, orderId))).filter((j) => j.kind === "personal_card");
  assert.equal(job.payload, null);
  assert.equal((await api.call(card, undefined, {cookie})).status, 410);
});

test("expired leases are reclaimed and a late attempt cannot overwrite the reclaimed card", async () => {
  const {f, api, cookie, orderId} = await cardPurchase();
  assert.equal((await api.call(card + "/input", cardInput, {cookie})).status, 202);
  await runPersonalCardJobs(db, f.clock, 1, async (input, stamp) => {
    f.advance(2);
    await runPersonalCardJobs(db, f.clock, 1);
    return {...generatePersonalCard(input, stamp), observation: "stale attempt"};
  });
  assert.equal((await api.call(card, undefined, {cookie})).body.payload.observation, cardInput.event);
  const [job] = (await db.select().from(jobs).where(eq(jobs.orderId, orderId))).filter((j) => j.kind === "personal_card");
  assert.equal(job.attempts, 2);
  f.advance(14 * 24 * 60 - 2);
  assert.equal((await api.call(card, undefined, {cookie})).status, 410);
});

test("retries transient card failures and discards expired or exhausted relationship input", async () => {
  const {f, api, cookie, orderId} = await cardPurchase();
  assert.equal((await api.call(card + "/input", cardInput, {cookie})).status, 202);
  const fault = async () => { throw new Error("synthetic_card_render_fault"); };
  const readJob = async (id: string) => (await db.select().from(jobs).where(eq(jobs.orderId, id)))
    .find((job) => job.kind === "personal_card")!;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await runPersonalCardJobs(db, f.clock, 1, fault, orderId);
    const job = await readJob(orderId);
    assert.equal(job.attempts, attempt);
    assert.equal(job.payload === null, attempt === 3);
    assert.equal(job.finishedAt !== null, attempt === 3);
    assert.equal((await api.call(card, undefined, {cookie})).body.state, attempt === 3 ? "failed" : "pending");
    f.advance(1);
  }
  await runPersonalCardJobs(db, f.clock, 1, undefined, orderId);
  assert.equal((await readJob(orderId)).attempts, 3);
  assert.equal((await api.call(card + "/input", cardInput, {cookie})).status, 409);

  const expiry = await cardPurchase();
  assert.equal((await expiry.api.call(card + "/input", cardInput, {cookie: expiry.cookie})).status, 202);
  expiry.f.advance(14 * 24 * 60 - 0.5);
  await runPersonalCardJobs(db, expiry.f.clock, 1, async (input, stamp) => {
    expiry.f.advance(0.5);
    return generatePersonalCard(input, stamp);
  }, expiry.orderId);
  assert.equal((await expiry.api.call(card, undefined, {cookie: expiry.cookie})).status, 410);
  assert.equal((await readJob(expiry.orderId)).payload, null);
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, expiry.orderId));
  assert.equal((await db.select().from(cards).where(eq(cards.roomId, room.id))).length, 0);
});

test("a restarted Node runtime reclaims the real lease and delivers exactly one card", {timeout: 100_000}, async () => {
  const purchase = await cardPurchase(new Date());
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, purchase.orderId));
  const reserve = createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const addr = reserve.address();
  assert.ok(addr && typeof addr === "object");
  const port = String(addr.port);
  const origin = "http://127.0.0.1:" + port;
  await new Promise<void>((resolve, reject) => reserve.close((error) => error ? reject(error) : resolve()));

  const eventual = async <T,>(label: string, limit: number, probe: () => Promise<T | undefined>) => {
    const until = Date.now() + limit;
    do {
      const value = await probe();
      if (value !== undefined) return value;
      await sleep(100);
    } while (Date.now() < until);
    throw new Error(label);
  };
  const start = () => spawn(process.execPath, [fileURLToPath(new URL("../server/start.mts", import.meta.url))], {
    env: {PATH: process.env.PATH, B2C_DATABASE_URL: process.env.B2C_DATABASE_URL, B2C_ORIGIN: origin, PORT: port},
    stdio: "ignore",
  });
  const ready = (child: ChildProcess) => eventual("runtime did not start", 10_000, async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("runtime exited before ready");
    const reply = await fetch(origin + "/healthz", {signal: AbortSignal.timeout(1000)}).catch(() => null);
    return reply?.status === 204 ? true : undefined;
  });
  const stop = async (child: ChildProcess, signal: NodeJS.Signals) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit", {signal: AbortSignal.timeout(7_000)});
    assert.equal(child.kill(signal), true);
    const [, actualSignal] = await exited;
    if (signal === "SIGKILL") assert.equal(actualSignal, signal);
  };
  const getJob = async () => (await db.select().from(jobs).where(eq(jobs.orderId, purchase.orderId)))
    .find((job) => job.kind === "personal_card")!;
  const cardRows = () => db.select().from(cards).where(eq(cards.roomId, room.id));

  let child = start();
  try {
    await ready(child);
    const lock = await pool.connect();
    try {
      await lock.query("begin");
      // The real worker commits its lease before its attempted insert hits this lock.
      await lock.query("lock table b2c.cards in share mode");
      const received = fetch(origin + "/api/b2c/me/card/input", {
        method: "POST", headers: {"Content-Type": "application/json", Origin: origin, Cookie: purchase.cookie},
        body: JSON.stringify(cardInput),
      }).catch(() => null);
      await eventual("worker did not try to persist the card", 4500, async () => {
        const {rows} = await pool.query<{waiting: boolean}>(`
          select exists (select 1 from pg_locks
            where relation = 'b2c.cards'::regclass and mode = 'RowExclusiveLock' and not granted) as waiting
        `);
        return rows[0].waiting ? true : undefined;
      });
      assert.equal((await getJob()).attempts, 1);
      await stop(child, "SIGKILL");
      assert.equal(await received, null);
    } finally {
      await lock.query("rollback");
      lock.release();
    }
    const interrupted = await getJob();
    assert.equal(interrupted.attempts, 1);
    assert.equal(interrupted.finishedAt, null);
    assert.ok(interrupted.leaseUntil && +interrupted.leaseUntil > Date.now());
    assert.equal((await cardRows()).length, 0);

    child = start();
    await ready(child);
    const address = origin + "/api/b2c/me/card";
    const headers = {Cookie: purchase.cookie};
    const pending = await fetch(address, {headers});
    assert.equal(pending.status, 202);
    assert.deepEqual(await pending.json(), {state: "pending"});
    assert.equal((await getJob()).attempts, 1);
    const readyCard = await eventual("stale lease was not recovered in the first eligible sweep", 73_000, async () => {
      const response = await fetch(address, {headers, signal: AbortSignal.timeout(2000)});
      if (response.status === 200) return response.json();
      assert.equal(response.status, 202);
      await response.body?.cancel();
    });
    assert.equal(readyCard.payload.observation, cardInput.event);
    const finished = await getJob();
    assert.equal(finished.attempts, 2);
    assert.equal(finished.payload, null);
    assert.ok(finished.finishedAt && +finished.finishedAt >= +interrupted.leaseUntil);
    assert.ok(+finished.finishedAt - +interrupted.leaseUntil <= 10_000);
    assert.equal((await cardRows()).length, 1);
    assert.equal((await fetch(address)).status, 401);
    console.info(JSON.stringify({p3_restart_recovery_ms_after_lease: +finished.finishedAt - +interrupted.leaseUntil,
      attempts: finished.attempts, cards: 1}));
  } finally {
    await stop(child, "SIGTERM");
  }
});

test("expired relationship purge is idempotent and preserves the payment order and event", async () => {
  const {f, api, cookie, orderId} = await cardPurchase();
  assert.equal((await api.call(card + "/input", cardInput, {cookie})).status, 202);
  await runPersonalCardJobs(db, f.clock);
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, orderId));
  f.advance(14 * 24 * 60);
  assert.equal((await api.call(card, undefined, {cookie})).status, 410);
  assert.ok(await purgeExpiredRelationships(db, f.clock) > 0);
  assert.equal(await purgeExpiredRelationships(db, f.clock), 0);
  assert.equal((await api.call(card, undefined, {cookie})).status, 401);
  assert.equal((await db.select().from(cards).where(eq(cards.roomId, room.id))).length, 0);
  assert.equal((await db.select().from(orders).where(eq(orders.id, orderId)))[0].state, "paid");
  assert.equal((await db.select().from(paymentEvents).where(eq(paymentEvents.orderId, orderId))).length, 1);
  await runPaymentJobs(db, f.payment, async () => {});
  assert.equal((await db.select().from(orders).where(eq(orders.id, orderId)))[0].paymentReview, null);
});

test("Chromium 360px takes the free diagnosis through synthetic paid card, invite, agreement and check-in",
  {skip: !process.env.B2C_BROWSER}, async () => {
    const {f, cookie} = await cardPurchase();
    const server = createServer();
    servers.add(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    server.on("request", createAppHandler(createRepository(db, f.clock), origin, {recordFunnel: createFunnelRecorder(db, "synthetic")}));
    const browser = await chromium.launch({executablePath: process.env.B2C_BROWSER});
    try {
      const context = await browser.newContext({viewport: {width: 360, height: 800}, locale: "ko-KR",
        permissions: ["clipboard-read", "clipboard-write"]});
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const writes: string[] = [];
      page.on("request", (request) => { if (request.method() !== "GET") writes.push(request.url()); });
      await page.goto(origin);
      await expect(page.locator(".sample")).toBeVisible();
      await Promise.all([
        page.waitForURL("**/?sample=1&lang=en#sample-title"),
        page.getByRole("link", {name: "Open the sample card"}).click(),
      ]);
      await expect(page.getByRole("link", {name: "Start my free receipt"})).toBeVisible();
      for (const axis of ["pace", "boundary", "expression", "reality", "commitment", "confidence"]) {
        await page.locator("#score-" + axis).selectOption("3");
      }
      await page.locator("[data-action=receipt]").click();
      await expect(page.locator(".ranked li")).toHaveCount(2);
      assert.equal(writes.length, 0);
      const [name, value] = cookie.split("=");
      await context.addCookies([{name, value, url: "https://127.0.0.1/", secure: true, httpOnly: true}]);
      await page.goto(origin + "/card?lang=ko");
      await expect(page.getByRole("heading", {name: "개인 대화 카드"})).toBeVisible();
      for (const key of ["event", "request", "concession", "timeZone", "waitHours"] as const) {
        await page.locator(`[name=${key}]`).fill(String(cardInput[key]));
      }
      await page.getByRole("button", {name: "개인 카드 만들기"}).click();
      await expect(page.getByRole("status")).toHaveText("카드를 준비하고 있어요…");
      await page.route("**/api/b2c/me/card", (route) => route.fulfill({status: 503}), {times: 1});
      await page.getByRole("button", {name: "상태 확인"}).click();
      await expect(page.getByRole("status")).toHaveText("연결이 끊겼어요. 잠시 후 자동으로 다시 확인할게요.");
      await runPersonalCardJobs(db, f.clock);
      await expect(page.getByRole("status")).toHaveText("카드가 준비됐어요.", {timeout: 8000});
      await page.locator("#card-tone").selectOption("firm");
      await expect(page.locator("#card-message")).toContainText("내가 원하는 건");
      await page.getByRole("button", {name: "문장 복사"}).click();
      await expect(page.getByRole("status")).toHaveText("복사했어요.");
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.locator("#card-message").textContent());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
      assert.equal(errors.length, 0);
      if (process.env.B2C_CARD_SCREENSHOT) {
        await page.screenshot({path: process.env.B2C_CARD_SCREENSHOT, fullPage: true});
      }
      await page.getByRole("button", {name: "초대 링크 만들기"}).click();
      const inviteLink = page.locator("#invite-link");
      await expect(inviteLink).toBeVisible();
      const address = new URL(await inviteLink.inputValue());
      address.searchParams.set("lang", "en");
      const crawler = await fetch(address.origin + address.pathname);
      assert.equal(crawler.status, 200);

      const guestContext = await browser.newContext({viewport: {width: 360, height: 800},
        locale: "en-US", timezoneId: "America/New_York"});
      const guest = await guestContext.newPage();
      guest.on("pageerror", (error) => errors.push(error.message));
      await guest.goto(address.href);
      await expect(guest.getByRole("button", {name: "Join room"})).toBeVisible();
      await guest.getByRole("checkbox").check();
      await guest.getByRole("button", {name: "Join room"}).click();
      await expect(guest.getByRole("heading", {name: "Plan your next conversation"})).toBeVisible();

      await page.getByRole("link", {name: "공동 방 열기"}).click();
      await page.getByRole("button", {name: "새 라운드 시작"}).click();
      await page.getByRole("checkbox", {name: "문자 · 5분"}).first().check();
      await page.getByRole("button", {name: "내 선택 저장"}).click();
      await expect(page.getByRole("status")).toContainText("내 선택을 저장했어요");
      await guest.getByRole("button", {name: "Refresh status"}).click();
      await guest.getByRole("checkbox", {name: "Text · 5 min"}).first().check();
      await guest.getByRole("button", {name: "Save my choices"}).click();
      await guest.getByRole("button", {name: "Accept", exact: true}).click();
      await page.getByRole("button", {name: "상태 새로고침"}).click();
      await page.getByRole("button", {name: "수락", exact: true}).click();
      await expect(page.getByRole("heading", {name: "공동 합의"})).toBeVisible();
      await expect(page.getByText("상대 현지 시각: ", {exact: false})).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
      f.advance(72 * 60);
      await page.getByRole("button", {name: "상태 새로고침"}).click();
      await page.getByRole("button", {name: "지킴", exact: true}).click();
      await expect(page.getByText("내 체크인을 저장했어요.")).toBeVisible();
      await guest.getByRole("button", {name: "Refresh status"}).click();
      await expect(guest.getByText("Partner’s check-in:", {exact: false})).toHaveCount(0);
      await guest.getByRole("button", {name: "Adjust", exact: true}).click();
      await expect(guest.getByText("Partner’s check-in: Kept")).toBeVisible();
      assert.equal(errors.length, 0);
      if (process.env.B2C_PAIR_SCREENSHOT) {
        await guest.screenshot({path: process.env.B2C_PAIR_SCREENSHOT, fullPage: true});
      }
      const boundaryPurchase = await cardPurchase();
      assert.equal((await boundaryPurchase.api.call(card + "/input", {
        ...cardInput, locale: "en", event: "They asked me not to contact them.",
      }, {cookie: boundaryPurchase.cookie})).status, 202);
      await runPersonalCardJobs(db, f.clock, 1, undefined, boundaryPurchase.orderId);
      const [boundaryName, boundaryValue] = boundaryPurchase.cookie.split("=");
      await guestContext.addCookies([{name: boundaryName, value: boundaryValue, url: "https://127.0.0.1/",
        secure: true, httpOnly: true}]);
      await guest.goto(origin + "/card?lang=en");
      await expect(guest.getByRole("status")).toHaveText("Your card is ready.");
      await expect(guest.locator("#card-guidance")).toContainText("Do not send a message or an invitation.");
      for (const id of ["card-copy", "card-invite", "pair-link"]) await expect(guest.locator("#" + id)).toBeHidden();
      assert.equal((await boundaryPurchase.api.call("/me/invite", {}, {cookie: boundaryPurchase.cookie})).status, 409);
      const observed = await db.select({event: funnelEvents.event}).from(funnelEvents).where(eq(funnelEvents.mode, "synthetic"));
      assert.deepEqual([...new Set(observed.map(({event}) => event))].sort(),
        ["agreement", "checkin", "checkout_open", "invite_claim", "landing", "pair_submit", "sample_view", "solo_view"]);
    } finally {
      await browser.close();
    }
  });

test("invite reissue, consent, concurrent claim and private two-person choices through check-in", async () => {
  const {f, api, cookie: buyer, orderId} = await cardPurchase();
  assert.equal((await api.call(card + "/input", cardInput, {cookie: buyer})).status, 202);
  await runPersonalCardJobs(db, f.clock);
  const first = await api.call("/me/invite", {}, {cookie: buyer});
  assert.equal(first.status, 201);
  const second = await api.call("/me/invite", {}, {cookie: buyer});
  assert.equal(second.status, 201);
  const tokenFor = (url: string) => new URLSearchParams(url.split("#")[1]).get("token");
  const claim = {token: tokenFor(second.body.url), consent: true, locale: "en", timeZone: "America/New_York"};
  assert.equal((await api.call("/invites/claim", {...claim, token: tokenFor(first.body.url)})).status, 404);
  assert.equal((await api.call("/invites/claim", {...claim, consent: false})).status, 422);
  assert.equal((await api.call("/invites/claim")).status, 405);
  const claims = await Promise.all(Array.from({length: 4}, () => api.call("/invites/claim", claim)));
  assert.deepEqual(claims.map((result) => result.status).sort(), [200, 404, 404, 404]);
  const partner = claims.find((result) => result.status === 200)?.cookie;
  assert.ok(partner);
  assert.equal((await api.call("/me/invite", {}, {cookie: buyer})).status, 409);
  assert.equal((await api.call("/me/invite", {}, {cookie: partner})).status, 403);
  assert.equal((await api.call(card, undefined, {cookie: partner})).status, 202);
  assert.equal((await api.call(card + "/input", cardInput, {cookie: partner})).status, 403);
  const path = "/me/pair";
  const view = (cookie: string) => api.call(path, undefined, {cookie});
  const post = (cookie: string, action: string, body: Record<string, unknown>) => api.call(path + "/" + action, body, {cookie});
  assert.equal((await post(buyer, "start", {revision: 0})).status, 201);
  const revision = (await view(buyer)).body.revision;
  const shared = [{slotId: "s1", channel: "call", minutes: 5}, {slotId: "s1", channel: "text", minutes: 15}];
  const privateChoice = {slotId: "s6", channel: "text", minutes: 30};
  assert.equal((await post(buyer, "submit", {revision, choices: [...shared, privateChoice]})).status, 200);
  assert.equal((await post(partner, "submit", {revision, choices: shared})).status, 409);
  assert.deepEqual((await view(partner)).body.ownChoices, []);
  let current = (await view(partner)).body.revision;
  assert.equal((await post(partner, "submit", {revision: current, choices: shared})).status, 200);
  let partnerView = (await view(partner)).body;
  assert.equal(partnerView.candidates.length, 2);
  assert.ok(!JSON.stringify(partnerView).includes('"minutes":30'));
  assert.equal(partnerView.timeZone, claim.timeZone);
  current = partnerView.revision;
  assert.equal((await post(partner, "submit", {revision: current, choices: [...shared, shared[0]]})).body.revision, current);
  assert.equal((await post(partner, "submit", {revision: current, choices: [privateChoice]})).body.error, "submissions_sealed");
  assert.equal((await post(buyer, "accept", {revision: current, candidateId: "s6:text:30"})).status, 422);
  assert.equal((await post(buyer, "accept", {revision: current, candidateId: "s1:call:5"})).status, 202);
  assert.equal((await post(partner, "accept", {revision: current, candidateId: "s1:text:15"})).status, 202);
  assert.equal((await view(buyer)).body.agreement, null);
  assert.equal((await post(partner, "accept", {revision: current, candidateId: "s1:call:5"})).status, 200);
  assert.equal((await view(buyer)).body.agreement.candidate.id, "s1:call:5");
  assert.equal((await post(partner, "withdraw", {revision: current})).status, 200);
  assert.equal((await view(buyer)).body.agreement, null);
  assert.equal((await api.call(card, undefined, {cookie: buyer})).status, 200);
  current = (await view(buyer)).body.revision;
  const votes = await Promise.all([buyer, partner].map((key) => post(key, "accept", {
    revision: current, candidateId: "s1:call:5",
  })));
  assert.deepEqual(votes.map((result) => result.status).sort(), [200, 202]);
  assert.equal((await post(buyer, "checkin", {revision: current, response: "kept", stopContact: false})).status, 409);
  f.advance(72 * 60);
  assert.equal((await post(buyer, "checkin", {revision: current, response: "kept", stopContact: false})).status, 200);
  partnerView = (await view(partner)).body;
  assert.equal(partnerView.checkin.own, null);
  assert.equal(partnerView.checkin.joint, null);
  assert.equal((await post(partner, "checkin", {revision: current, response: "adjust", stopContact: false})).status, 200);
  assert.deepEqual((await view(partner)).body.checkin.joint, {own: "adjust", partner: "kept"});
  assert.equal((await post(partner, "checkin", {revision: current, response: "skip", stopContact: true})).status, 200);
  assert.equal((await view(buyer)).status, 410);
  assert.equal((await api.call(card, undefined, {cookie: buyer})).status, 200);
  const other = await cardPurchase();
  assert.equal((await other.api.call(path, undefined, {cookie: other.cookie})).body.agreement, undefined);
  assert.equal((await db.select().from(rooms).where(eq(rooms.orderId, orderId))).length, 1);
});


test("product throttling is persistent, scope-separated and clock bounded", async () => {
  const f = fixture();
  const consume = productRate(db, "synthetic rate fixture key", f.clock);
  const rules = await Promise.all(Array.from({length: 12}, () => consume("invite-claim", "127.0.0.74")));
  assert.equal(rules.filter((code) => code === 200).length, 10);
  assert.equal(await consume("invite-claim", "::ffff:127.0.0.74"), 429);
  assert.equal(await consume("invite-create", "127.0.0.74"), 200);
  assert.equal(await consume("invite-claim", "not-a-trusted-ip"), 503);
  f.advance(10);
  assert.equal(await consume("invite-claim", "127.0.0.74"), 200);
  assert.throws(() => createRuntime({NODE_ENV: "production", B2C_ORIGIN: "https://b2c.example.test",
    B2C_PAYMENT_MODE: "synthetic"}), /sandbox_payment_mode_required/);
});

test("AI reservations use the paid buyer and a shared monthly ceiling, then recheck after refund", async () => {
  const {f, api, orderId, transactionId} = await cardPurchase();
  const [room] = await db.select().from(rooms).where(eq(rooms.orderId, orderId));
  const [member] = await db.select().from(members).where(eq(members.roomId, room.id));
  const reportId = randomUUID();
  await db.insert(aiReports).values({id: reportId, orderId, roomId: room.id, memberId: member.id,
    revision: 0, consentVersion: "ai-v1", consentAt: f.clock(), expiresAt: room.expiresAt, requestHash: "fixture"});
  const [job] = await db.insert(jobs).values({orderId, kind: "ai_report", revision: 0, attempts: 1,
    leaseUntil: new Date(+f.clock() + 60_000), payload: {reportId}}).returning();
  const zero = createAiLeaseStore(db, {monthlyCents: 0, requestCapCents: 1}, f.clock);
  assert.equal(await zero.reserve(job.id, 1), "budget");
  const store = createAiLeaseStore(db, {monthlyCents: 1, requestCapCents: 1}, f.clock);
  const input = {schemaVersion: aiSchema, promptVersion: aiPrompt, jobId: job.id, locale: "en",
    model: aiModels[0], maxOutputTokens: 600,
    facts: {eventType: "Paused the conversation", goal: "Find a time", tone: "warm", stopContact: false}};
  const provider = {...syntheticAiProvider, async infer(...args: Parameters<typeof syntheticAiProvider.infer>) {
    assert.equal(await store.reserve(job.id, 1), "duplicate");
    assert.equal((await api.postEvent(adjustment(f, transactionId))).status, 200);
    return syntheticAiProvider.infer(...args);
  }};
  assert.equal(await processAiLease({env: {B2C_AI_ENABLED: "true"}, input, attempt: 1, consentVersion: "ai-v1", store,
    provider}), "inactive");
  assert.equal((await db.select().from(aiReports).where(eq(aiReports.id, reportId)))[0].output, null);
  assert.equal((await db.select().from(aiReservations).where(eq(aiReservations.jobId, job.id))).length, 1);
  assert.equal(await store.reserve(job.id, 1), "inactive");
});
