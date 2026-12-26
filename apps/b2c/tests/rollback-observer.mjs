// Mounted read-only inside the isolated product container. No session or card
// leaves this process. Only fixed phase names may reach Docker logs.
import {existsSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {isDeepStrictEqual} from "node:util";
import {connectDatabase} from "./db/client.mts";
import {loadPaymentConfig} from "./server/payment-config.mts";
import {createPayments, purchaseToken, purchaseCookie} from "./server/payments.mts";
import {digestToken} from "./server/session.mts";
import {sku} from "./server/payment-provider.mts";

let phase = "init";
function requireOk(value) { if (!value) throw new Error("check_failed"); }

async function run() {
  const env = process.env;
  requireOk(env.B2C_DATABASE_URL === "postgresql://b2c_runner:local-fixture-only@127.0.0.1/unstandard_b2c" &&
    (env.B2C_ORIGIN === "https://rollback.example.test" || /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(env.B2C_ORIGIN)) && env.B2C_SANDBOX_CHECKOUT_PAUSED === "true" &&
    env.B2C_PAYMENT_MODE === "sandbox" && env.B2C_AI_ENABLED === "false" && env.CURRENT !== env.PRIOR);
  const {provider, tokenKey, origin} = loadPaymentConfig(env);
  const auth = "Basic " + Buffer.from("b2c:" + env.B2C_SANDBOX_ACCESS_KEY).toString("base64");
  const {db, pool} = connectDatabase(env);
  const call = (path, cookie, body, authorized = true) => fetch("http://127.0.0.1:8080" + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
    headers: {...(authorized ? {authorization: auth} : {}), ...(cookie ? {cookie} : {}),
      ...(body ? {origin, "content-type": "application/json", "idempotency-key": randomUUID()} : {})},
    body: body && JSON.stringify(body),
  });
  const count = async () => (await pool.query("select count(*)::int as n from b2c.orders")).rows[0].n;
  async function ready(revision) {
    phase = "readiness";
    for (let i = 0; i < 220; i++) {
      const res = await call("/healthz", null, null, false).catch(() => null);
      if (res?.status === 204 && res.headers.get("x-b2c-revision") === revision) {
        requireOk((await call("/readyz", null, null, false)).status === 401);
        requireOk((await call("/readyz")).status === 204);
        return;
      }
      await delay(400);
    }
    throw new Error("timeout");
  }
  try {
    await ready(env.CURRENT);
    phase = "seed";
    requireOk(await count() === 0);
    // Synthetic settlement only in the observer. App containers use stock images.
    const id = randomUUID();
    const row = orderId => ({id, orderId, priceId: provider.priceId, quantity: 1,
      currency: "USD", unitSubtotal: "899", status: "draft", paidAt: null, customerId: null});
    // Seed a pre-pause purchase with a standalone, network-free double.
    // Never mutate or enable the app's paused Sandbox provider.
    requireOk(provider.mode === "sandbox" && provider.checkoutEnabled === false);
    const seedProvider = {
      mode: provider.mode, priceId: provider.priceId,
      validateCatalog: async () => {},
      createTransaction: async order => row(order.id),
    };
    const pay = createPayments(db, seedProvider, tokenKey, origin);
    const token = purchaseToken();
    phase = "seed_order";
    const order = await pay.createOrder(randomUUID(), digestToken(token), "ko");
    phase = "seed_settlement";
    await pay.ingest({id: randomUUID(), type: "transaction.completed", occurredAt: new Date(),
      payment: {...row(order.id), status: "completed", paidAt: new Date(), customerId: randomUUID(),
        settlementEmail: "fixture@example.invalid"}});
    phase = "claim";
    const claim = await call("/api/b2c/orders/claim", purchaseCookie(token).split(";")[0], {orderId: order.id});
    requireOk(claim.status === 200);
    const cookie = claim.headers.get("set-cookie")?.split(";")[0];
    requireOk(cookie);
    phase = "card";
    const card = "/api/b2c/me/card";
    const input = {event: "meeting", request: "reschedule", concession: "later", waitHours: 2,
      tone: "warm", locale: "ko", timeZone: "Asia/Seoul", stopContact: false};
    requireOk((await call(card + "/input", cookie, input)).status === 202);
    let original;
    for (let i = 0; i < 25; i++) {
      const res = await call(card, cookie);
      if (res.status === 200) { original = await res.json(); break; }
      requireOk(res.status === 202);
      await delay(400);
    }
    requireOk(original?.payload?.locale === "ko");
    const pauseProof = purchaseCookie(purchaseToken()).split(";")[0];
    async function verify(marker) {
      phase = "pause";
      const rejected = await call("/api/b2c/orders", pauseProof, {sku, locale: "ko"});
      requireOk(rejected.status === 503 && (await rejected.json()).error === "checkout_paused");
      requireOk(await count() === 1);
      phase = "continuity";
      requireOk((await call(card)).status === 401);
      const res = await call(card, cookie);
      requireOk(res.status === 200 && isDeepStrictEqual(await res.json(), original));
      console.log(marker);
    }
    await verify("seeded");
    phase = "worker";
    const deadline = Date.now() + 230000;
    while (!existsSync("/tmp/check-after-worker")) { requireOk(Date.now() < deadline); await delay(300); }
    await ready(env.CURRENT);
    await verify("resumed");
    await ready(env.PRIOR);
    await verify("predecessor");
    await ready(env.CURRENT);
    await verify("restored");
  } finally { await pool.end(); }
}
run().catch(() => { console.error("probe failed: " + phase); process.exitCode = 1; });
