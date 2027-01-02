import { databaseTarget } from "../db/client.mts";

export class Blocked extends Error {}
export function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Blocked(`missing_${name}`);
  return value;
}
export function allowWrites(action: string) {
  if (required("B2C_SANDBOX_WRITE_CONFIRM") !== action) throw new Blocked("sandbox_write_confirmation_required");
}
// Pure configuration gate shared by the read-only preflight and the write harness.
export function checkoutPrerequisites(origin: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.B2C_E2E_VERIFY_LOCAL_LEDGER !== "1") throw new Blocked("sandbox_ledger_verification_required");
  if (!env.B2C_DATABASE_URL) throw new Blocked("missing_B2C_DATABASE_URL");
  let localDatabase: boolean;
  try { localDatabase = databaseTarget(env).local; }
  catch { throw new Blocked("sandbox_ledger_database_target_invalid"); }
  if (!localDatabase) throw new Blocked("sandbox_ledger_probe_requires_local_database");

  const refundToken = env.B2C_POLAR_E2E_REFUND_TOKEN;
  if (!refundToken) throw new Blocked("missing_B2C_POLAR_E2E_REFUND_TOKEN");
  if (!/^polar_oat_[a-z0-9_-]+$/i.test(refundToken) || refundToken === env.B2C_POLAR_ACCESS_TOKEN) {
    throw new Blocked("separate_sandbox_refund_token_required");
  }
  const accessKey = new URL(origin).protocol === "http:" ? null : env.B2C_SANDBOX_ACCESS_KEY;
  if (accessKey === undefined) throw new Blocked("missing_B2C_SANDBOX_ACCESS_KEY");
  if (accessKey !== null && !/^[a-f0-9]{64}$/i.test(accessKey)) {
    throw new Blocked("invalid_sandbox_access_key");
  }
  return { refundToken, accessKey };
}

export async function summarize(layer: string, run: () => Promise<Record<string, unknown>>) {
  try {
    const data = await run();
    console.log(JSON.stringify({ layer, status: "PASS", ...data }));
  } catch (error) {
    const status = error instanceof Blocked ? "BLOCKED" : "FAIL";
    // Only stable codes may reach evidence. Browser/DB/SDK errors can contain private request data.
    const reason = error instanceof Error && /^(?:[a-z_0-9]{3,100}|missing_[A-Z_0-9]{3,100})$/.test(error.message)
      ? error.message : "operation_failed";
    console.log(JSON.stringify({ layer, status, reason }));
    process.exitCode = status === "BLOCKED" ? 78 : 1;
  }
}

export const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
