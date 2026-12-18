import { createServer } from "node:http";
import { json } from "./response.mts";
import { createRuntime } from "./runtime.mts";
import { hasSandboxAccess, polarWebhookPath, sandboxAuthChallenge } from "./sandbox-access.mts";

const port = Number(process.env.PORT ?? 4173);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");

const host = process.env.B2C_BIND_HOST ?? "127.0.0.1";
if (host !== "127.0.0.1" && host !== "0.0.0.0") throw new Error("Invalid B2C_BIND_HOST");
const publicBind = host === "0.0.0.0";
const live = process.env.B2C_PAYMENT_MODE === "live";
const accessKey = live ? process.env.B2C_LIVE_ACCESS_KEY : process.env.B2C_SANDBOX_ACCESS_KEY;
const revision = process.env.RENDER_GIT_COMMIT ?? process.env.B2C_REVISION;
if (publicBind && ((!live && process.env.B2C_PAYMENT_MODE !== "sandbox") ||
    !accessKey || !/^[a-f0-9]{64}$/i.test(accessKey) ||
    !process.env.B2C_ORIGIN?.startsWith("https://"))) {
  throw new Error("Protected HTTPS origin and access key are required for a public bind");
}

const { pool, handler, sweepCardJobs } = createRuntime(process.env, undefined, wakeCardJobs);
const activeRequests = new Set<Promise<void>>();
let stopping = false;
const server = createServer((req, res) => {
  if (stopping) {
    res.setHeader("Connection", "close");
    json(res, 503, {error: "service_draining"});
    return;
  }
  async function serve() {
    if (req.method === "GET" && req.url === "/healthz") {
      if (revision && /^[a-f0-9]{40}$/.test(revision)) res.setHeader("X-B2C-Revision", revision);
      res.writeHead(204, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (publicBind && req.url !== polarWebhookPath && !hasSandboxAccess(accessKey, req.headers.authorization)) {
      res.writeHead(401, {
        "Cache-Control": "no-store",
        "WWW-Authenticate": live ? 'Basic realm="UNSTANDARD"' : sandboxAuthChallenge,
      }).end();
      return;
    }
    if (req.method === "GET" && req.url === "/readyz") {
      // Probe through the app's own role and require a table from the current schema.
      const ready = await pool.query("select 1 from b2c.funnel_events limit 0").then(() => true, () => false);
      res.writeHead(ready ? 204 : 503, { "Cache-Control": "no-store" }).end();
      return;
    }
    await handler(req, res);
  }
  // The handler can outlive the socket, for example while binding a checkout.
  const work = serve().catch(() => {
    console.error("b2c_request_failed");
    res.destroy();
  }).finally(() => activeRequests.delete(work));
  activeRequests.add(work);
});
const idleSweepMinutes = Number(process.env.B2C_IDLE_CARD_SWEEP_MINUTES ?? "6");
if (!Number.isInteger(idleSweepMinutes) || idleSweepMinutes < 6 || idleSweepMinutes > 30) {
  throw new Error("Invalid B2C_IDLE_CARD_SWEEP_MINUTES");
}
const idleSweepMs = idleSweepMinutes * 60_000;
let cardWork: Promise<void> | undefined;
let cardTimer: ReturnType<typeof setTimeout> | undefined;
let rescanRequested = false;

function scheduleCardJobs(delay: number) {
  if (stopping) return;
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => {
    let nextDelay = idleSweepMs;
    cardWork = sweepCardJobs().then((next) => {
      if (next !== null) nextDelay = Math.min(idleSweepMs, Math.max(1_000, next - Date.now()));
    }).catch(() => {
      nextDelay = 30_000;
      console.error("b2c_card_worker_failed");
    }).finally(() => {
      cardWork = undefined;
      scheduleCardJobs(rescanRequested ? 0 : nextDelay);
      rescanRequested = false;
    });
  }, delay);
  cardTimer.unref();
}

function wakeCardJobs() {
  if (cardWork) rescanRequested = true;
  else scheduleCardJobs(0);
}

server.listen(port, host, () => {
  console.info("b2c_server_listening");
  wakeCardJobs();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(cardTimer);
    const deadline = setTimeout(() => {
      console.error("b2c_drain_timeout");
      process.exit(1);
    }, 8_000);
    const ingressClosed = new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    void Promise.all([ingressClosed, ...activeRequests, cardWork]).then(() => pool.end()).catch(() => {
      console.error("b2c_drain_failed");
      process.exit(1);
    }).finally(() => {
      clearTimeout(deadline);
    });
  });
}
