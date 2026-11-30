import { randomBytes } from "node:crypto";
import { createFunnelRecorder } from "./funnel.mts";
import { productRate } from "./product-rate.mts";
import type { HttpRequest } from "./request.mts";
import { connectDatabase } from "../db/client.mts";
import { createAppHandler } from "./http.mts";
import { loadPaymentConfig } from "./payment-config.mts";
import { createPaymentHandler } from "./payment-http.mts";
import { createPayments } from "./payments.mts";
import { nextPersonalCardAttempt, runPersonalCardJobs } from "./personal-card-worker.mts";
import { createRepository } from "./repository.mts";

export function createRuntime(env: NodeJS.ProcessEnv, platformIp?: (req: HttpRequest) => string | undefined, afterCardJob?: () => void) {
  const origin = env.B2C_ORIGIN;
  if (!origin) throw new Error("B2C_ORIGIN is required");
  const settings = env.B2C_PAYMENT_MODE ? loadPaymentConfig(env, !platformIp) : null;
  if (platformIp && !settings) throw new Error("Sandbox config required for the isolated hosted runtime");
  const { pool, db } = connectDatabase(env);
  const payment = settings ? createPayments(db, settings.provider, settings.tokenKey, origin) : null;
  const rate = productRate(db, env.B2C_PRODUCT_RATE_KEY ?? settings?.tokenKey ?? randomBytes(32));
  const recordFunnel = createFunnelRecorder(db, settings ? "sandbox" : "synthetic");
  const handler = createAppHandler(createRepository(db), origin, {
    serveStatic: !platformIp,
    productRate: (scope, request) => rate(scope, platformIp ? platformIp(request) : request.socket.remoteAddress),
    recordFunnel,
    runCardJob: (orderId) => runPersonalCardJobs(db, undefined, 1, undefined, orderId).finally(() => afterCardJob?.()),
    payment: payment ? createPaymentHandler(payment, origin, platformIp, (orderId) => recordFunnel("checkout_open", orderId)) : undefined,
  });
  return { pool, handler, async sweepCardJobs() {
    await runPersonalCardJobs(db);
    return nextPersonalCardAttempt(db);
  } };
}
