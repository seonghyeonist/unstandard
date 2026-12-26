// Trusted supervisor only. Send one JSON object over an anonymous stdin pipe,
// never via argv, shell literals, a file, or CI output. Close the writer at EOF.
// Use a fresh process per role. The webhook listener runs separately.
import { constants, fstatSync } from "node:fs";
import { Socket } from "node:net";
import { databaseTarget } from "../db/client.mts";
import { loadPaymentConfig } from "../server/payment-config.mts";
import { checkoutPrerequisites } from "./sandbox-helpers.mts";

async function receive() {
  const input = fstatSync(0);
  // Windows libuv marks anonymous stdio pipes with S_IFIFO, while Stats.isFIFO()
  // returns false there. Also require Node's pipe/socket stream, never a file or TTY.
  const windowsPipe = process.platform === "win32" &&
    (input.mode & constants.S_IFMT) === constants.S_IFIFO &&
    process.stdin instanceof Socket && !process.stdin.isTTY;
  if (!input.isFIFO() && !input.isSocket() && !windowsPipe) throw new Error();
  const timer = setTimeout(() => process.stdin.destroy(new Error()), 5000);
  const data = Buffer.alloc(8192);
  let size = 0;
  try {
    for await (const chunk of process.stdin) {
      if (!Buffer.isBuffer(chunk) || size + chunk.length > data.length) throw new Error();
      size += chunk.copy(data, size);
      chunk.fill(0);
    }
    return JSON.parse(data.toString("utf8", 0, size)) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
    process.stdin.destroy();
    data.fill(0);
  }
}

const [role, flag] = process.argv.slice(2);
const app = role === "app";
const keys = ["B2C_DATABASE_URL", "B2C_PAYMENT_TOKEN_KEY", "B2C_POLAR_ACCESS_TOKEN",
  "B2C_POLAR_WEBHOOK_SECRET", ...(app ? [] : ["B2C_POLAR_E2E_REFUND_TOKEN"])];
try {
  if (!["app", "preflight", "checkout"].includes(role) || process.argv.length > 4 ||
      (flag !== undefined && flag !== "--check") ||
      Object.keys(process.env).some(k => keys.includes(k) || k.startsWith("POLAR_") ||
        k.startsWith("B2C_LIVE_") || k === "B2C_POLAR_E2E_REFUND_TOKEN" ||
        k === "B2C_SANDBOX_ACCESS_KEY" || (k.startsWith("B2C_POLAR_") && !["B2C_POLAR_ORGANIZATION_ID", "B2C_POLAR_PRODUCT_ID"].includes(k))) ||
      process.env.B2C_PAYMENT_MODE !== "sandbox" || process.env.B2C_AI_ENABLED === "true" ||
      process.env.B2C_BIND_HOST && process.env.B2C_BIND_HOST !== "127.0.0.1" ||
      process.env.B2C_ORIGIN !== "http://127.0.0.1:" + (process.env.PORT ?? "4173")) throw new Error();
  const values = await receive();
  if (Object.keys(values).length !== keys.length) throw new Error();
  for (const key of keys) {
    const value = values[key];
    if (typeof value !== "string" || !value || /[\s\0]/.test(value)) throw new Error();
    process.env[key] = value;
  }
  if (/^polar_oat_/i.test(process.env.B2C_POLAR_WEBHOOK_SECRET ?? "") ||
      new Set(Object.values(values)).size !== keys.length) throw new Error();
  if (!databaseTarget().local) throw new Error();
  const { origin } = loadPaymentConfig(process.env, true);
  if (!app) checkoutPrerequisites(origin);
  if (flag === "--check") {
    console.log("private_input_validated_" + role);
  } else if (app) {
    await import("../server/start.mts");
  } else if (role === "preflight") {
    process.argv.push("--checkout");
    await import("./polar-preflight.mts");
  } else {
    await import("./checkout-sandbox.mts");
  }
} catch {
  console.error("private_sandbox_blocked");
  process.exitCode = 78;
} finally {
  if (!app || flag || process.exitCode) for (const key of keys) delete process.env[key];
}
