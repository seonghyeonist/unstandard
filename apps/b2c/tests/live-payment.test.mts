import test from "node:test";
import assert from "node:assert/strict";
import { loadPaymentConfig, loadRuntimePaymentConfig } from "../server/payment-config.mts";
import { hostedCheckout } from "../server/polar-provider.mts";
import { InvalidWebhook } from "../server/payment-provider.mts";
import { createPayments, PaymentError } from "../server/payments.mts";
import type { Database } from "../db/client.mts";

const org = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const product = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const env = {
  B2C_PAYMENT_MODE: "live", NODE_ENV: "production", B2C_ORIGIN: "https://unstandard.app",
  B2C_LIVE_DB_HOST: "db.invalid", B2C_EXPECT_DB_HOST: "db.invalid",
  B2C_DATABASE_URL: "postgresql://db.invalid/unstandard_b2c", B2C_RECOVERY_ADMISSION_REQUIRED: "true",
  B2C_LIVE_PAYMENT_TOKEN_KEY: "a".repeat(64), B2C_LIVE_POLAR_ORGANIZATION_ID: org,
  B2C_LIVE_POLAR_PRODUCT_ID: product, B2C_LIVE_POLAR_ACCESS_TOKEN: ["polar", "oat", "fixture"].join("_"),
  B2C_LIVE_POLAR_WEBHOOK_SECRET: "fixture".repeat(5),
};

test("sandbox helpers and mixed or misplaced live credentials fail closed", () => {
  assert.throws(() => loadPaymentConfig(env));
  for (const change of [{B2C_POLAR_ACCESS_TOKEN: "unused"}, {B2C_SANDBOX_ACCESS_KEY: "unused"},
    {B2C_EXPECT_DB_HOST: "other.invalid"}, {B2C_RECOVERY_ADMISSION_REQUIRED: "false"},
    {B2C_ORIGIN: "https://unstandard.app.invalid"}, {B2C_LIVE_POLAR_PRODUCT_ID: ""}]) {
    assert.throws(() => loadRuntimePaymentConfig({...env, ...change}));
  }
});

test("live checkout and returning URL stay off while stale events are rejected", async () => {
  const {provider} = loadRuntimePaymentConfig(env);
  assert.equal(provider.mode, "live");
  assert.equal(provider.checkoutEnabled, false);
  assert.equal(loadRuntimePaymentConfig({...env, B2C_LIVE_CHECKOUT: "enabled"}).provider.checkoutEnabled, false);
  assert.equal(loadRuntimePaymentConfig({...env, B2C_LIVE_CHECKOUT: "enabled",
    B2C_LIVE_CHECKOUT_CONFIRM: org + ":" + product}).provider.checkoutEnabled, false);
  await assert.rejects(provider.createTransaction({id: org, createdAt: new Date()}), /checkout_paused/);
  await assert.rejects(provider.checkoutUrl(org), /checkout_paused/);
  await assert.rejects(provider.verifyWebhook("{}", {"webhook-timestamp": "1000000000"}), InvalidWebhook);
});

test("hosted checkout URLs are environment-bound", () => {
  assert.equal(hostedCheckout("https://buy.polar.sh/checkout/a", "live"), "https://buy.polar.sh/checkout/a");
  for (const host of ["sandbox.polar.sh", "buy.sandbox.polar.sh", "evil@polar.sh", "polar.sh.invalid"]) {
    assert.throws(() => hostedCheckout("https://" + host + "/checkout/a", "live"));
  }
  assert.throws(() => hostedCheckout("https://buy.polar.sh/checkout/a", "sandbox"));
});

test("mock catalog and reconciliation bind organization, amount, currency and refunds without network", async () => {
  const {provider} = loadRuntimePaymentConfig(env);
  const price = {amount_type: "fixed", price_amount: 899, price_currency: "usd", tax_behavior: "exclusive"};
  const catalog = {organization_id: org, prices: [price]};
  const checkout = {id: "c", organization_id: org, product_id: product, amount: 899, currency: "usd",
    product_price_id: "p", metadata: {b2c_order_id: org}, discount_amount: 0, status: "succeeded"};
  const order = {id: "o", checkout_id: "c", product_id: product, metadata: checkout.metadata,
    billing_reason: "purchase", discount_amount: 0, applied_balance_amount: 0, subtotal_amount: 899,
    net_amount: 899, tax_amount: 90, currency: "usd", items: [{product_price_id: "p", amount: 899}],
    paid: true, created_at: new Date().toISOString()};
  const refund = {order_id: "o", status: "succeeded", currency: "usd", amount: 899, tax_amount: 89};
  const pagination = {max_page: 1};
  Object.defineProperty(provider, "client", { value: {
    products: {get: async () => catalog}, checkouts: {get: async () => checkout},
    orders: {list: async () => ({items: [order]})},
    disputes: {list: async () => ({items: [], pagination})},
    refunds: {list: async () => ({items: [refund], pagination})},
  }});
  await provider.validateCatalog();
  catalog.organization_id = product;
  await assert.rejects(provider.validateCatalog(), /catalog_mismatch/);
  assert.equal((await provider.getTransaction("c")).status, "completed");
  order.net_amount = 898;
  await assert.rejects(provider.getTransaction("c"), /order_mismatch/);
  order.net_amount = 899;
  checkout.currency = "eur";
  await assert.rejects(provider.getTransaction("c"), /checkout_mismatch/);
  checkout.currency = "usd";
  assert.equal((await provider.getAdjustments("c"))[0].type, "partial");
  refund.tax_amount++;
  assert.equal((await provider.getAdjustments("c"))[0].type, "full");
});

test("paused checkout creates no order even when calling the payment layer directly", async () => {
  const {provider, tokenKey, origin} = loadRuntimePaymentConfig(env);
  let accesses = 0;
  const db = new Proxy({} as Database, {get() { accesses++; throw Error("unexpected_database_access"); }});
  const payments = createPayments(db, provider, tokenKey, origin);
  await assert.rejects(payments.createOrder("request-fixture", "owner-fixture", "en"),
    (err: unknown) => err instanceof PaymentError && err.status === 503 && err.code === "checkout_paused");
  assert.equal(accesses, 0);
});
