import { createMailSink } from "../server/mail-delivery.mts";
import { connectDatabase, databaseTarget } from "../db/client.mts";
import { loadPaymentConfig, loadRuntimePaymentConfig } from "../server/payment-config.mts";
import { createPayments } from "../server/payments.mts";
import { runPaymentJobs } from "../server/payment-worker.mts";
import { createWriteAdmission } from "../server/write-admission.mts";
import { allowWrites, Blocked, summarize } from "./sandbox-helpers.mts";

const live = process.env.B2C_PAYMENT_MODE === "live";
await summarize(live ? "live_payment_jobs" : "sandbox_payment_jobs", async () => {
  if (live) {
    if (process.env.B2C_LIVE_WORKER_CONFIRM !== "reconcile-b2c-live") throw new Blocked("live_confirmation_required");
  } else allowWrites("reconcile-b2c-sandbox");
  const config = live ? loadRuntimePaymentConfig(process.env, true) : loadPaymentConfig(process.env, true);
  if (!config || config.provider.mode !== (live ? "live" : "sandbox")) throw new Blocked("payment_mode_mismatch");
  const send = await createMailSink(process.env, live);
  const writeAdmission = createWriteAdmission(process.env, !live && process.env.NODE_ENV !== "production" &&
    process.env.B2C_DB_FIXTURES === "disposable-loopback" && databaseTarget().local);
  const { db, pool } = connectDatabase();
  try {
    const result = await runPaymentJobs(db, createPayments(db, config.provider, config.tokenKey, config.origin),
      send, undefined, writeAdmission);
    if (result.exhausted || result.retryable) throw new Error("payment_jobs_incomplete");
    return result;
  } finally {
    await pool.end();
  }
});
