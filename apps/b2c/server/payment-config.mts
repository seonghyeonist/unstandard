import { PolarLiveProvider, PolarSandboxProvider } from "./polar-provider.mts";

export function sandboxOrigin(origin: string, local = false) {
  const url = new URL(origin);
  const loopback = local && url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.origin !== origin || (url.protocol !== "https:" && !loopback) ||
      url.hostname === "unstandard.app" || url.hostname.endsWith(".unstandard.app") ||
      /^unstandard-m9qj(?:-|\.)/.test(url.hostname)) throw new Error("isolated_b2c_origin_required");
  return origin;
}

export function loadPaymentConfig(env: NodeJS.ProcessEnv = process.env, local = false) {
  if (env.B2C_PAYMENT_MODE !== "sandbox") throw new Error("sandbox_payment_mode_required");
  if (Object.keys(env).some(k => k.startsWith("B2C_LIVE_"))) throw new Error("mixed_payment_credentials");
  const origin = sandboxOrigin(env.B2C_ORIGIN ?? "", local);
  const tokenKey = env.B2C_PAYMENT_TOKEN_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(tokenKey)) throw new Error("sandbox_payment_token_key_required");
  const paused = env.B2C_SANDBOX_CHECKOUT_PAUSED;
  if (paused !== undefined && paused !== "true" && paused !== "false") {
    throw new Error("invalid_sandbox_checkout_pause");
  }
  const provider = new PolarSandboxProvider({
    accessToken: env.B2C_POLAR_ACCESS_TOKEN ?? "",
    organizationId: env.B2C_POLAR_ORGANIZATION_ID ?? "",
    productId: env.B2C_POLAR_PRODUCT_ID ?? "",
    webhookSecret: env.B2C_POLAR_WEBHOOK_SECRET ?? "",
    origin,
  }, paused !== "true");
  return { origin, provider, tokenKey };
}

// Sandbox utilities intentionally retain the narrower loader above.
export function loadRuntimePaymentConfig(env: NodeJS.ProcessEnv = process.env, local = false) {
  if (env.B2C_PAYMENT_MODE !== "live") return loadPaymentConfig(env, local);
  if (Object.keys(env).some(k => k.startsWith("B2C_POLAR_") || k.startsWith("B2C_SANDBOX_") ||
      k === "B2C_PAYMENT_TOKEN_KEY" || k === "B2C_LOCAL_MAIL_SINK" || k === "B2C_DB_FIXTURES")) {
    throw new Error("mixed_payment_credentials");
  }
  const origin = env.B2C_ORIGIN ?? "";
  if (origin !== "https://unstandard.app" || env.NODE_ENV !== "production" ||
      env.B2C_RECOVERY_ADMISSION_REQUIRED !== "true" || !env.B2C_LIVE_DB_HOST ||
      env.B2C_LIVE_DB_HOST !== env.B2C_EXPECT_DB_HOST ||
      new URL(env.B2C_DATABASE_URL ?? "").hostname !== env.B2C_LIVE_DB_HOST ||
      ["localhost", "127.0.0.1", "[::1]"].includes(env.B2C_LIVE_DB_HOST)) {
    throw new Error("live_runtime_isolation_required");
  }
  const tokenKey = env.B2C_LIVE_PAYMENT_TOKEN_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(tokenKey) || tokenKey === env.B2C_LIVE_ACCESS_KEY) {
    throw new Error("live_payment_key_required");
  }
  const organizationId = env.B2C_LIVE_POLAR_ORGANIZATION_ID ?? "";
  const productId = env.B2C_LIVE_POLAR_PRODUCT_ID ?? "";
  // Commercial admission, age assurance, and support have not been approved.
  // Keep settlement, reconciliation and recovery available; legacy flags cannot open sales.
  const enabled = false;
  const provider = new PolarLiveProvider({
    accessToken: env.B2C_LIVE_POLAR_ACCESS_TOKEN ?? "",
    organizationId, productId,
    webhookSecret: env.B2C_LIVE_POLAR_WEBHOOK_SECRET ?? "",
    origin,
  }, enabled);
  return { origin, provider, tokenKey };
}
