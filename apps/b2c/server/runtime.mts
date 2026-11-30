import { randomBytes } from "node:crypto";
import { createFunnelRecorder } from "./funnel.mts";
import { productRate } from "./product-rate.mts";
import type { HttpRequest } from "./request.mts";
import { connectDatabase, databaseTarget } from "../db/client.mts";
import { createAppHandler } from "./http.mts";
import { loadPaymentConfig } from "./payment-config.mts";
import { createPaymentHandler } from "./payment-http.mts";
import { createPayments } from "./payments.mts";
import { nextPersonalCardAttempt, runPersonalCardJobs } from "./personal-card-worker.mts";
import { createRepository } from "./repository.mts";
import { createAiJobs } from "./ai-jobs.mts";
import { syntheticAiProvider } from "./ai-provider.mts";

export function createRuntime(env: NodeJS.ProcessEnv, platformIp?: (req: HttpRequest) => string | undefined, afterCardJob?: () => void) {
  const origin = env.B2C_ORIGIN;
  if (!origin) throw new Error("B2C_ORIGIN is required");
  const settings = env.B2C_PAYMENT_MODE ? loadPaymentConfig(env, !platformIp) : null;
  if (platformIp && !settings) throw new Error("Sandbox config required for the isolated hosted runtime");
  const useAi = env.B2C_AI_ENABLED === "true" && env.B2C_AI_PROVIDER === "synthetic" &&
    env.NODE_ENV !== "production" && env.B2C_DB_FIXTURES === "disposable-loopback" && !platformIp &&
    env.B2C_BIND_HOST !== "0.0.0.0" && new URL(origin).protocol === "http:" && databaseTarget(env).local;
  const { pool, db } = connectDatabase(env);
  const ai = useAi ? createAiJobs(db, {provider: syntheticAiProvider,
    monthlyCents: Number(env.B2C_AI_MONTHLY_CENTS ?? 0), requestCapCents: Number(env.B2C_AI_REQUEST_CAP_CENTS ?? 0)}) : null;
  const payment = settings ? createPayments(db, settings.provider, settings.tokenKey, origin) : null;
  const rate = productRate(db, env.B2C_PRODUCT_RATE_KEY ?? settings?.tokenKey ?? randomBytes(32));
  const recordFunnel = createFunnelRecorder(db, settings ? "sandbox" : "synthetic");
  const handler = createAppHandler(createRepository(db), origin, {
    serveStatic: !platformIp,
    productRate: (scope, request) => rate(scope, platformIp ? platformIp(request) : request.socket.remoteAddress),
    recordFunnel,
    ai: ai ? {wake: () => afterCardJob?.()} : undefined,
    runCardJob: (orderId) => runPersonalCardJobs(db, undefined, 1, undefined, orderId).finally(() => afterCardJob?.()),
    payment: payment ? createPaymentHandler(payment, origin, platformIp, (orderId) => recordFunnel("checkout_open", orderId)) : undefined,
  });
  return { pool, handler, async sweepCardJobs() {
    await runPersonalCardJobs(db);
    const [card, report] = await Promise.all([nextPersonalCardAttempt(db), ai?.sweep() ?? null]);
    return card === null ? report : report === null ? card : Math.min(card, report);
  } };
}
