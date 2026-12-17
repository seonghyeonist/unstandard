import assert from "node:assert/strict";
import {execFileSync, spawn, type ChildProcess} from "node:child_process";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import {databaseTarget} from "../db/client.mts";
import {createRuntime} from "../server/runtime.mts";
import {hasSandboxAccess, sandboxAuthChallenge} from "../server/sandbox-access.mts";

const database = databaseTarget();
const revision = process.env.GITHUB_SHA ?? "";
const pinggy = process.env.B2C_PINGGY_FREE === "1";
const localhostRun = process.env.B2C_LOCALHOST_RUN === "1";
const clientPath = process.env.B2C_CLOUDFLARED;
if (!database.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback" ||
    [Boolean(clientPath), pinggy, localhostRun].filter(Boolean).length !== 1 || !/^[0-9a-f]{40}$/.test(revision)) {
  throw new Error("Protected HTTPS verification requires an isolated PostgreSQL fixture and a pinned revision");
}
const issuedUrl = localhostRun ? /https:\/\/[a-z0-9-]+\.lhr\.life(?=[\s"]|$)/i :
  pinggy ? /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pinggy-free\.link\b/i : /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const tunnelProvider = localhostRun ? "localhost.run" : pinggy ? "pinggy-free" : "cloudflare-quick-tunnel";

const secret = randomBytes(32).toString("hex");
const fixtureId = randomBytes(16).toString("hex");
const auth = "Basic " + Buffer.from("b2c:" + secret).toString("base64");
const pages = ["/", "/?sample=1&lang=ko", "/card", "/invite", "/pair"];
const {pool, handler} = createRuntime({
  NODE_ENV: "production", B2C_AI_ENABLED: "false",
  B2C_ORIGIN: "http://127.0.0.1", B2C_DATABASE_URL: database.value,
});
const server = createServer((req, res) => {
  if (!hasSandboxAccess(secret, req.headers.authorization)) {
    res.writeHead(401, {"WWW-Authenticate": sandboxAuthChallenge, "X-B2C-Fixture": fixtureId, "Cache-Control": "no-store"}).end();
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, {"Cache-Control": "no-store"}).end();
    return;
  }
  if (req.url === "/readyz") {
    void pool.query("select 1 from b2c.funnel_events limit 0").then(
      () => res.writeHead(204, {"Cache-Control": "no-store", "X-B2C-Revision": revision}).end(),
      () => res.writeHead(503, {"Cache-Control": "no-store"}).end(),
    );
    return;
  }
  if (!pages.includes(req.url ?? "")) {
    res.writeHead(404, {"Cache-Control": "no-store"}).end();
    return;
  }
  void handler(req, res);
});

function tunnelOrigin(child: ChildProcess) {
  return new Promise<string>((resolve, reject) => {
    let recent = "";
    function transportState() {
      const forwarding = /remote forward success/i.test(recent) ? "accepted" :
        /remote port forwarding failed|administratively prohibited/i.test(recent) ? "rejected" : "unconfirmed";
      const session = /Authenticated to/i.test(recent) ? "authenticated" : "unconfirmed";
      return `ssh=${session}:forwarding=${forwarding}:reported_https=${/https:\/\//i.test(recent)}`;
    }
    const timer = setTimeout(() => reject(new Error("protected_https_url_unavailable:" + transportState())), 30_000);
    function parse(chunk: Buffer) {
      recent = (recent + chunk.toString("utf8")).slice(-8192).replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
      const url = recent.match(issuedUrl)?.[0];
      if (url) {
        clearTimeout(timer);
        resolve(new URL(url).origin);
      }
    }
    child.stdout?.on("data", parse);
    child.stderr?.on("data", parse);
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("protected_https_client_launch_failed"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const httpStatus = recent.match(/(?:status(?:_code)?[ :=]+|error code[ :=]+)([45][0-9]{2})/i)?.[1];
      const reason = /lookup |network is unreachable|no such host/i.test(recent) ? "network" :
        /rate.limit|too many requests/i.test(recent) ? "rate_limit" :
        /failed to request quick Tunnel|failed to unmarshal quick Tunnel/i.test(recent) ? "quick_tunnel_request" :
        /context deadline exceeded|timed? out|timeout/i.test(recent) ? "timeout" : "unclassified";
      reject(new Error("protected_https_client_stopped:" + reason + ":exit=" + code +
        (httpStatus ? ":http=" + httpStatus : "") + ":" + transportState()));
    });
  });
}

function probe(origin: string, path: string, authorized = false, method = "GET") {
  return fetch(origin + path, {method, redirect: "error", signal: AbortSignal.timeout(4_000),
    headers: authorized ? {authorization: auth} : {}});
}

async function verifyIngress(origin: string) {
  const rejected = await probe(origin, "/readyz");
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get("www-authenticate"), sandboxAuthChallenge);
  await rejected.body?.cancel();
  for (const path of pages) {
    const denied = await probe(origin, path);
    assert.equal(denied.status, 401);
    await denied.body?.cancel();
    const page = await probe(origin, path, true);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("cache-control") ?? "", /no-store/);
    const content = await page.text();
    if (path === "/?sample=1&lang=ko") assert.match(content, /<html lang="ko">/);
  }
  assert.equal((await probe(origin, "/api/b2c/webhooks/polar", true, "POST")).status, 405);
  assert.equal((await probe(origin, "/checkout", true)).status, 404);
  assert.equal((await probe(origin, "/api/b2c/me/ai", true)).status, 404);
}

function pinnedSshHostKey(directory: string, host: string, port: string, type: string, expected: string) {
  let keys: string[];
  try {
    const scanned = execFileSync("ssh-keyscan", ["-T", "8", "-t", type, "-p", port, host],
      {encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "inherit"]});
    keys = [...new Set(scanned.trim().split("\n").filter(Boolean))];
  } catch {
    throw new Error("protected_https_provider_host_key_unavailable");
  }
  assert.equal(keys.length, 1, "protected_https_provider_expected_one_host_key");
  const path = join(directory, "known_hosts");
  writeFileSync(path, keys[0] + "\n", {mode: 0o600, flag: "wx"});
  const fingerprint = execFileSync("ssh-keygen", ["-lf", path, "-E", "sha256"], {encoding: "utf8"}).trim().split(/\s+/)[1];
  assert.equal(fingerprint, expected, "protected_https_provider_host_key_mismatch");
  return path;
}

let keyDirectory: string | undefined;
let tunnel: ChildProcess | undefined;
let externalOrigin: string | undefined;
let passed = false;
try {
  await pool.query("select 1 from b2c.funnel_events limit 0");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const localOrigin = "http://127.0.0.1:" + address.port;
  await verifyIngress(localOrigin);
  console.info(JSON.stringify({revision, ingress: "loopback", protectedPages: pages.length, writesBlocked: true}));
  const stdio = ["ignore", "pipe", "pipe"] as const;
  if (localhostRun || pinggy) {
    keyDirectory = mkdtempSync(join(tmpdir(), "b2c-ssh-host-"));
    const host = localhostRun ? "localhost.run" : "free.pinggy.io";
    const port = localhostRun ? "22" : "443";
    const knownHost = localhostRun
      ? pinnedSshHostKey(keyDirectory, host, port, "ed25519", "SHA256:pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM")
      : pinnedSshHostKey(keyDirectory, host, port, "rsa", "SHA256:nFd5rfJMGuZXvfeRzJ/BtT3TfksAxTWMajcrHRcI7AM");
    const destination = localhostRun ? ["nokey@" + host, "--", "--output", "json"] : ["http@" + host, "x:https"];
    tunnel = spawn("ssh", ["-v", "-F", "/dev/null", "-T", "-p", port, "-o", "BatchMode=yes",
      "-o", "PreferredAuthentications=none", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10",
      "-o", "StrictHostKeyChecking=yes", "-o", "GlobalKnownHostsFile=/dev/null",
      "-o", "UserKnownHostsFile=" + knownHost, "-o", "ExitOnForwardFailure=yes",
      "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2",
      "-R", (localhostRun ? "80" : "0") + ":127.0.0.1:" + address.port, ...destination], {stdio: [...stdio]});
  } else {
    tunnel = spawn(clientPath!, ["tunnel", "--no-autoupdate", "--protocol", "http2",
      "--url", localOrigin], {stdio: [...stdio]});
  }
  const origin = await tunnelOrigin(tunnel);
  externalOrigin = origin;
  console.info(JSON.stringify({revision, issuedHost: new URL(origin).hostname}));
  let ready = false;
  let lastStatus: number | undefined;
  const deadline = Date.now() + 80_000;
  const states = new Set<string>();
  while (!ready && Date.now() < deadline) {
    const response = await fetch(origin + "/readyz", {
      redirect: "manual", signal: AbortSignal.timeout(4000),
    }).catch((error: unknown) => {
      const cause = error instanceof Error ? error.cause : null;
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      states.add(/^[A-Z0-9_]{1,48}$/.test(code) ? code : "network");
      return null;
    });
    if (response) states.add(String(response.status));
    lastStatus = response?.status;
    ready = response?.status === 401 && response.headers.get("x-b2c-fixture") === fixtureId;
    await response?.body?.cancel();
    if (!ready) await delay(2000);
  }
  console.info(JSON.stringify({readiness: [...states]}));
  assert.ok(ready, "protected_https_rehearsal_not_ready:" + (lastStatus ?? "network"));
  const readyResponse = await probe(origin, "/readyz", true);
  assert.equal(readyResponse.status, 204);
  assert.equal(readyResponse.headers.get("x-b2c-revision"), revision);
  await verifyIngress(origin);
  passed = true;
} finally {
  try {
    if (tunnel && tunnel.exitCode === null && tunnel.signalCode === null) {
      const stopped = once(tunnel, "exit", {signal: AbortSignal.timeout(5000)});
      tunnel.kill("SIGTERM");
      await stopped;
    }
  } finally {
    if (tunnel?.exitCode === null && tunnel.signalCode === null) tunnel.kill("SIGKILL");
    if (keyDirectory) rmSync(keyDirectory, {recursive: true, force: true});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
    if (externalOrigin) {
      let retiredStatus: number | undefined;
      for (let n = 0; n < 6 && !retiredStatus; n++) {
        const response = await probe(externalOrigin, "/readyz").catch(() => null);
        if (response && [404, 410, 502, 503, 530].includes(response.status) &&
            !response.headers.has("x-b2c-fixture")) retiredStatus = response.status;
        await response?.body?.cancel();
        if (!retiredStatus) await delay(1500);
      }
      console.info(JSON.stringify({revision, ingress: tunnelProvider,
        host: new URL(externalOrigin).hostname, externalChecksPassed: passed, retiredStatus,
        checkedAtUtc: new Date().toISOString()}));
      assert.ok(retiredStatus, "protected_https_retirement_not_confirmed");
    }
  }
}
