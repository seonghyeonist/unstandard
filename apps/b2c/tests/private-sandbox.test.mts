import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";

test("private Sandbox input reaches the real config loaders and fails closed", () => {
  const env = { B2C_PAYMENT_MODE: "sandbox", B2C_ORIGIN: "http://127.0.0.1:4173",
    B2C_POLAR_ORGANIZATION_ID: randomUUID(), B2C_POLAR_PRODUCT_ID: randomUUID(),
    B2C_E2E_VERIFY_LOCAL_LEDGER: "1" };
  const app = { B2C_DATABASE_URL: "postgres://127.0.0.1/unstandard_b2c",
    B2C_PAYMENT_TOKEN_KEY: randomBytes(32).toString("hex"),
    B2C_POLAR_WEBHOOK_SECRET: randomUUID(), B2C_POLAR_ACCESS_TOKEN: "polar_oat_" + randomUUID() };
  const verifier = { ...app, B2C_POLAR_E2E_REFUND_TOKEN: "polar_oat_" + randomUUID() };
  function probe(role: string, payload: object, ok: boolean, extra = {}) {
    const result = spawnSync(process.execPath, ["scripts/private-sandbox.mts", role, "--check"],
      { input: JSON.stringify(payload), env: { ...env, ...extra }, timeout: 15000, encoding: "utf8" });
    assert.equal(result.status, ok ? 0 : 78);
    assert.equal(result.stdout.trim(), ok ? "private_input_validated_" + role : "");
    assert.equal(result.stderr.trim(), ok ? "" : "private_sandbox_blocked");
  }
  probe("app", app, true);
  probe("preflight", verifier, true);
  probe("checkout", verifier, true);
  probe("app", verifier, false);
  probe("app", { ...app, B2C_POLAR_WEBHOOK_SECRET: app.B2C_POLAR_ACCESS_TOKEN }, false);
  probe("checkout", { ...verifier, B2C_POLAR_WEBHOOK_SECRET: verifier.B2C_POLAR_E2E_REFUND_TOKEN }, false);
  probe("checkout", app, false);
  probe("checkout", { ...verifier, B2C_POLAR_E2E_REFUND_TOKEN: app.B2C_POLAR_ACCESS_TOKEN }, false);
  probe("app", app, false, { B2C_POLAR_E2E_WEBHOOK_TOKEN: randomUUID() });
  probe("app", app, false, { B2C_PAYMENT_MODE: "live" });
  probe("app", { ...app, B2C_DATABASE_URL: "postgres://example.org/unstandard_b2c" }, false);
});
