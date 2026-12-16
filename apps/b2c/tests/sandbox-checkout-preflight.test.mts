import assert from "node:assert/strict";
import { test } from "node:test";
import { Blocked, checkoutPrerequisites } from "../scripts/sandbox-helpers.mts";

const env = {
  B2C_DATABASE_URL: "postgresql://localhost/unstandard_b2c",
  B2C_E2E_VERIFY_LOCAL_LEDGER: "1",
  B2C_POLAR_ACCESS_TOKEN: "polar_oat_fixture_app",
  B2C_POLAR_E2E_REFUND_TOKEN: "polar_oat_fixture_refund",
};
const origin = "http://127.0.0.1:3100";

test("checkout requires a disposable local ledger before write steps", () => {
  assert.throws(() => checkoutPrerequisites(origin, { ...env, B2C_E2E_VERIFY_LOCAL_LEDGER: "" }),
    { name: "Error", message: "sandbox_ledger_verification_required" });
  for (const [database, reason] of [
    ["", "missing_B2C_DATABASE_URL"],
    ["not-a-url", "sandbox_ledger_database_target_invalid"],
    ["postgresql://sandbox.example/unstandard_b2c", "sandbox_ledger_probe_requires_local_database"],
  ]) {
    assert.throws(() => checkoutPrerequisites(origin, { ...env, B2C_DATABASE_URL: database,
      B2C_EXPECT_DB_HOST: "sandbox.example" }), (error) => error instanceof Blocked && error.message === reason);
  }
});

test("checkout requires a separate refund credential without making API calls", () => {
  assert.throws(() => checkoutPrerequisites(origin, { ...env, B2C_POLAR_E2E_REFUND_TOKEN: "" }),
    /missing_B2C_POLAR_E2E_REFUND_TOKEN/);
  for (const token of [env.B2C_POLAR_ACCESS_TOKEN, "invalid-token"]) {
    assert.throws(() => checkoutPrerequisites(origin, { ...env, B2C_POLAR_E2E_REFUND_TOKEN: token }),
      /separate_sandbox_refund_token_required/);
  }
  assert.deepEqual(checkoutPrerequisites(origin, env), { refundToken: env.B2C_POLAR_E2E_REFUND_TOKEN, accessKey: null });
});

test("a protected HTTPS checkout needs a separate access key", () => {
  const protectedOrigin = "https://sandbox.example";
  assert.throws(() => checkoutPrerequisites(protectedOrigin, env), /missing_B2C_SANDBOX_ACCESS_KEY/);
  assert.throws(() => checkoutPrerequisites(protectedOrigin, { ...env, B2C_SANDBOX_ACCESS_KEY: "invalid" }),
    /invalid_sandbox_access_key/);
  assert.equal(checkoutPrerequisites(protectedOrigin, { ...env, B2C_SANDBOX_ACCESS_KEY: "a".repeat(64) }).accessKey,
    "a".repeat(64));
});
