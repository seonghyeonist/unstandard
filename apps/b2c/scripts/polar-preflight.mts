import { connectDatabase } from "../db/client.mts";
import { paymentEvents } from "../db/schema.mts";
import { loadPaymentConfig } from "../server/payment-config.mts";
import { Blocked, checkoutPrerequisites, required, summarize } from "./sandbox-helpers.mts";
import { reconcileSandboxHistory } from "./polar-checkout-reconciliation.mts";

await summarize("polar_sandbox_preflight", async () => {
  for (const key of ["B2C_PAYMENT_MODE", "B2C_ORIGIN", "B2C_PAYMENT_TOKEN_KEY", "B2C_POLAR_ACCESS_TOKEN",
    "B2C_POLAR_ORGANIZATION_ID", "B2C_POLAR_PRODUCT_ID", "B2C_POLAR_WEBHOOK_SECRET"]) required(key);
  const { origin, provider } = loadPaymentConfig(process.env, true);
  const checkout = process.argv.includes("--checkout");
  if (checkout) {
    checkoutPrerequisites(origin);
    const { pool, db } = connectDatabase();
    try {
      await db.select({ id: paymentEvents.id }).from(paymentEvents).limit(0);
    } catch {
      throw new Blocked("sandbox_ledger_unavailable_before_checkout");
    } finally {
      await pool.end();
    }
  }

  try {
    await provider.validateCatalog();
    if (checkout) {
      const history = await reconcileSandboxHistory(
        provider.client, required("B2C_POLAR_ORGANIZATION_ID"), required("B2C_POLAR_PRODUCT_ID"),
      );
      if ("payment_read_http_status" in history && [401, 403].includes(history.payment_read_http_status ?? 0)) {
        throw new Blocked("sandbox_payment_history_credentials_or_permission");
      }
      if (!history.ready_for_rehearsal) throw new Blocked("previous_sandbox_checkout_requires_reconciliation");
    }
  } catch (error) {
    if (error instanceof Error && "statusCode" in error && [401, 403].includes(Number(error.statusCode))) {
      throw new Blocked("sandbox_api_credentials_or_permission");
    }
    throw error;
  }
  return { catalog: "USD_899_one_time", environment: "sandbox",
    ...(checkout ? { checkout_config: "validated_locally", ledger_read: "PASS", prior_sandbox_history: "PASS", refund_write: "NOT_RUN" } : {}) };
});
