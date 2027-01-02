import assert from "node:assert/strict";
import test from "node:test";
import {loadPaymentConfig, loadRuntimePaymentConfig} from "../server/payment-config.mts";

const id = "11111111-1111-4111-8111-111111111111";
const product = "22222222-2222-4222-8222-222222222222";
const env = {
  B2C_PAYMENT_MODE: "sandbox", B2C_ORIGIN: "https://sandbox.example.test",
  B2C_PAYMENT_TOKEN_KEY: "a".repeat(64), B2C_POLAR_ACCESS_TOKEN: "polar_oat_fixture",
  B2C_POLAR_WEBHOOK_SECRET: "fixture-signing-only-value", B2C_POLAR_ORGANIZATION_ID: id,
  B2C_POLAR_PRODUCT_ID: product,
};

test("Sandbox checkout pause preserves defaults and fails closed on invalid or mixed settings", () => {
  assert.equal(loadPaymentConfig(env).provider.checkoutEnabled, true);
  assert.equal(loadPaymentConfig({...env, B2C_SANDBOX_CHECKOUT_PAUSED: "false"}).provider.checkoutEnabled, true);
  assert.throws(() => loadPaymentConfig({...env, B2C_SANDBOX_CHECKOUT_PAUSED: "ture"}), /invalid_sandbox_checkout_pause/);
  assert.throws(() => loadRuntimePaymentConfig({
    B2C_PAYMENT_MODE: "live", B2C_SANDBOX_CHECKOUT_PAUSED: "true",
  }), /mixed_payment_credentials/);
});

test("Sandbox pause stops new and resumed checkout creation but keeps existing transaction lookup", async () => {
  const {provider} = loadPaymentConfig({...env, B2C_SANDBOX_CHECKOUT_PAUSED: "true"});
  assert.equal(provider.checkoutEnabled, false);
  const calls = {create: 0, get: 0, list: 0};
  Object.defineProperty(provider, "client", {value: {
    checkouts: {
      create: async () => {calls.create++; throw new Error("unexpected_create_call");},
      get: async () => {
        calls.get++;
        return {id: "fixture-checkout", organization_id: id, product_id: product, currency: "usd",
          amount: 899, discount_amount: 0, status: "open", url: "https://sandbox.polar.sh/checkout/fixture",
          metadata: {b2c_order_id: id}};
      },
    },
    orders: {list: async () => {calls.list++; return {items: []};}},
  }});
  await assert.rejects(provider.createTransaction({id, createdAt: new Date(0)}), /checkout_paused/);
  await assert.rejects(provider.checkoutUrl("fixture-checkout"), /checkout_paused/);
  assert.deepEqual(calls, {create: 0, get: 0, list: 0});
  const existing = await provider.getTransaction("fixture-checkout");
  assert.equal(existing.orderId, id);
  assert.equal(existing.status, "draft");
  assert.deepEqual(calls, {create: 0, get: 1, list: 1});
});
