import { createMailSink } from "../server/mail-delivery.mts";
import { connectDatabase, databaseTarget } from "../db/client.mts";
import { loadPaymentConfig, loadRuntimePaymentConfig } from "../server/payment-config.mts";
import { createPayments } from "../server/payments.mts";
import { paymentBacklog, runPaymentJobs } from "../server/payment-worker.mts";
import { createWriteAdmission } from "../server/write-admission.mts";
import { allowWrites, Blocked, summarize } from "./sandbox-helpers.mts";

import { spawn } from "node:child_process";
import { watchPayments, WorkerConfigurationBlocked } from "../server/payment-scheduler.mts";

// Keep single-run exit codes for cron. A supervised process can instead use --watch.
if (process.argv[2] === "--watch") {
  const stop = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => stop.abort());
  await watchPayments(() => new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [process.argv[1]], {
      stdio: ["ignore", "inherit", "inherit"], timeout: 110_000, killSignal: "SIGKILL"
    });
    child.once("error", () => resolve(1));
    child.once("close", code => resolve(code ?? 1));
  }), stop.signal).catch(error => {
    // The scheduler already emitted the redacted alert. Preserve EX_CONFIG for
    // the external supervisor instead of turning it into a retryable exit 1.
    if (!(error instanceof WorkerConfigurationBlocked)) throw error;
    process.exitCode = 78;
  });
} else await runOnce();

async function runOnce() {
  const live = process.env.B2C_PAYMENT_MODE === "live";
  await summarize(live ? "live_payment_jobs" : "sandbox_payment_jobs", async () => {
    if (live) {
      if (process.env.B2C_LIVE_WORKER_CONFIRM !== "reconcile-b2c-live") throw new Blocked("live_confirmation_required");
    } else allowWrites("reconcile-b2c-sandbox");
    const config = live ? loadRuntimePaymentConfig(process.env, true) : loadPaymentConfig(process.env, true);
    if (!config || config.provider.mode !== (live ? "live" : "sandbox")) throw new Blocked("payment_mode_mismatch");
    // Delivery configuration errors must not suspend refund checks.
    let deliveryUnavailable = false;
    const send = await createMailSink(process.env, live).catch(() => {
      deliveryUnavailable = true;
      return async () => { throw new Error("delivery_configuration_missing"); };
    });
    const writeAdmission = createWriteAdmission(process.env, !live && process.env.NODE_ENV !== "production" &&
      process.env.B2C_DB_FIXTURES === "disposable-loopback" && databaseTarget().local);
    const { db, pool } = connectDatabase();
    try {
      const payment = createPayments(db, config.provider, config.tokenKey, config.origin);
      const started = Date.now();
      const result = await runPaymentJobs(db, payment, send, undefined, writeAdmission, !deliveryUnavailable);
      const queue = await paymentBacklog(db, payment);
      const metrics = { deliveryUnavailable, ...result, ...queue, durationMs: Date.now() - started };
      if (deliveryUnavailable || queue.dead || queue.disabled || result.retryable || result.exhausted || queue.ready || queue.overdue ||
          result.finished >= 25 || metrics.durationMs >= 60_000) {
        console.error(JSON.stringify({alert: "payment_jobs_attention", ...metrics}));
      }
      if (result.exhausted || result.retryable) throw new Error("payment_jobs_incomplete");
      if (deliveryUnavailable || queue.dead || queue.disabled) {
        // Cron still sees failure. The supervisor keeps refund sweeps on schedule.
        console.error(JSON.stringify({alert:"payment_jobs_stalled", deliveryUnavailable}));
        process.exitCode = 2;
        return {...metrics, status:"FAIL"};
      }
      return metrics;
    } finally {
      await pool.end();
    }
  });
}
