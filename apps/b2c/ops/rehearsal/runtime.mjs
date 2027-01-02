// Synthetic-only wrapper. Build on a reviewed immutable product, not the controller.
import {randomBytes, randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import {setTimeout as sleep} from "node:timers/promises";

const host = /^https:\/\/unstandard-rehearsal-[0-9a-f]{32}\.onrender\.com$/;
const key = /^[0-9a-f]{64}$/;
function expect(ok) { if (!ok) throw Error("rehearsal_unconfirmed"); }
function scope(env) {
  expect(host.test(env.B2C_ORIGIN) && key.test(env.B2C_SANDBOX_ACCESS_KEY)
    && /^[a-f0-9]{40}$/.test(env.B2C_REVISION));
}

export function validate(env) {
  scope(env);
  expect(env.B2C_PAYMENT_MODE === "sandbox" && env.B2C_AI_ENABLED === "false"
    && env.B2C_SANDBOX_CHECKOUT_PAUSED === "true" && env.B2C_RECOVERY_ADMISSION_REQUIRED === "true"
    && !Object.keys(env).some(k => /^(B2C_LIVE_|B2C_TEST_|B2C_MAIL_CONTROL_|B2C_RECOVERY_LEDGER_|CONTROL_|RECOVERY_|SYNTHETIC_RENDER_|RENDER_API_|NEON_API_|RESEND_)/.test(k))
    && !env.B2C_LOCAL_MAIL_SINK && !env.RENDER_GIT_COMMIT
    && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(env.B2C_EXPECT_DB_HOST)
    && new URL(env.B2C_DATABASE_URL).hostname === env.B2C_EXPECT_DB_HOST
    && !/^[0-9.]+$/.test(env.B2C_EXPECT_DB_HOST));
}

// An invalid order body and no idempotency key ensure a missing pause cannot buy.
export async function probe(env, request = fetch) {
  scope(env);
  const auth = "Basic " + Buffer.from("b2c:" + env.B2C_SANDBOX_ACCESS_KEY).toString("base64");
  async function check(path, status, headers = {}, error) {
    const r = await request(env.B2C_ORIGIN + path, {redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(8000), headers,
      ...(error && {method:"POST", body:"{}"})});
    expect(r.status === status);
    if (error) expect((await r.json()).error === error);
    else await r.body?.cancel();
    return r.headers;
  }
  expect((await check("/healthz",204)).get("x-b2c-revision") === env.B2C_REVISION);
  await check("/readyz",401);
  await check("/readyz",204,{authorization:auth});
  await check("/api/b2c/me/card",401,{authorization:auth});
  await check("/api/b2c/webhooks/polar",401,{"content-type":"application/json"},"invalid_signature");
  const headers = {authorization:auth, "content-type":"application/json",
    cookie:"__Host-b2c_purchase=" + randomBytes(32).toString("base64url")};
  await check("/api/b2c/orders",403,{...headers,origin:"https://wrong.invalid"},"origin");
  await check("/api/b2c/orders",503,{...headers,origin:env.B2C_ORIGIN},"checkout_paused");
  console.info("protected routes, unsigned webhook rejection and purchase pause verified", env.B2C_REVISION);
}

function destination(env) {
  expect(host.test(env.PROBE_ALERT_ORIGIN) && env.PROBE_ALERT_ORIGIN !== env.B2C_ORIGIN
    && key.test(env.PROBE_ALERT_KEY) && env.PROBE_ALERT_KEY !== env.B2C_SANDBOX_ACCESS_KEY);
}
export async function alert(env, code, id, request = fetch) {
  destination(env);
  const r = await request(env.PROBE_ALERT_ORIGIN + "/worker-alert", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(4000),
    headers:{authorization:"Bearer " + env.PROBE_ALERT_KEY,"content-type":"application/json","idempotency-key":id},
    body:JSON.stringify({alert:"payment_worker_failed",exit:code,revision:env.B2C_REVISION,id}),
  });
  expect(r.status === 204 && r.headers.get("x-alert-id") === id);
}

// A fresh process per sweep. No overlap, bounded crash restart, no retry on 78.
// Exit 2 is a stalled queue and must not disable subsequent refund sweeps.
export async function supervise(signal, tick, report, wait = sleep) {
  let failures = 0;
  while (!signal.aborted) {
    const started = Date.now();
    const code = await tick();
    if (code === 0) {
      console.info("worker tick ok");
      failures = 0;
    } else {
      const id = randomUUID();
      try { await report(code,id); }
      catch { console.error("worker_alert_unconfirmed",id); }
      if (code === 78) return 78;
      if (code !== 2 && ++failures >= 4) return 1;
      if (code === 2) failures = 0;
    }
    if (signal.aborted) break;
    try { await wait(Math.max(6000, 60000 - (Date.now() - started)), undefined, {signal}); }
    catch (err) { if (!signal.aborted) throw err; }
  }
  return 0;
}

export async function start(role, env) {
  validate(env);
  const {PROBE_ALERT_KEY, PROBE_ALERT_ORIGIN, ...childEnv} = env;
  if (role === "web") {
    expect(env.RENDER_EXTERNAL_URL === env.B2C_ORIGIN && env.B2C_BIND_HOST === "0.0.0.0"
      && !PROBE_ALERT_KEY && !PROBE_ALERT_ORIGIN && !env.B2C_SANDBOX_WRITE_CONFIRM);
    return import("./server/start.mts");
  }
  expect(role === "worker" && env.B2C_SANDBOX_WRITE_CONFIRM === "reconcile-b2c-sandbox");
  destination(env);
  const stop = new AbortController();
  for (const sig of ["SIGINT","SIGTERM"]) process.once(sig, () => stop.abort());
  const dir = await mkdtemp("/tmp/synthetic-sink-");
  try {
    const tick = () => new Promise(resolve => {
      const worker = spawn(process.execPath, ["scripts/payment-jobs.mts"], {
        env:{...childEnv,B2C_LOCAL_MAIL_SINK:dir}, stdio:["ignore","ignore","pipe"], timeout:110000, killSignal:"SIGKILL"});
      // Preserve queue attention even when the sweep exits zero. Never forward raw diagnostics.
      let attention = false;
      worker.stderr?.on("data", () => { attention = true; });
      worker.once("error", () => resolve(1));
      worker.once("close", code => resolve(code === 0 && attention ? 2 : [0,2,78].includes(code) ? code : 1));
    });
    process.exitCode = await supervise(stop.signal,tick,(code,id) => alert(env,code,id));
  } finally { await rm(dir,{recursive:true,force:true}); }
}
