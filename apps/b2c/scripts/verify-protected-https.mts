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
const clientPath = process.env.B2C_CLOUDFLARED;
if (!database.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback" ||
    (!clientPath && !pinggy) || !/^[0-9a-f]{40}$/.test(revision)) {
  throw new Error("Protected HTTPS verification requires an isolated PostgreSQL fixture and a pinned revision");
}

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
    const timer = setTimeout(() => reject(new Error("protected_https_url_unavailable")), 30_000);
    function parse(chunk: Buffer) {
      recent = (recent + chunk.toString("utf8")).slice(-8192);
      const url = pinggy ? recent.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pinggy-free\.link\b/i)?.[0] : recent.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0];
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
      reject(new Error("protected_https_client_stopped:" + reason + ":exit=" + code + (httpStatus ? ":http=" + httpStatus : "")));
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

function verifyPinggyKey(directory: string) {
  let keys: string[];
  try {
    const scanned = execFileSync("ssh-keyscan", ["-T", "8", "-t", "rsa", "-p", "443", "free.pinggy.io"],
      {encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "inherit"]});
    keys = [...new Set(scanned.trim().split("\n").filter(Boolean))];
  } catch {
    throw new Error("protected_https_provider_host_key_unavailable");
  }
  assert.equal(keys.length, 1, "protected_https_provider_expected_one_host_key");
  const path = join(directory, "known_hosts");
  writeFileSync(path, keys[0] + "\n", {mode: 0o600, flag: "wx"});
  const fingerprint = execFileSync("ssh-keygen", ["-lf", path, "-E", "sha256"], {encoding: "utf8"}).trim().split(/\s+/)[1];
  assert.equal(fingerprint, "SHA256:nFd5rfJMGuZXvfeRzJ/BtT3TfksAxTWMajcrHRcI7AM",
    "protected_https_provider_host_key_mismatch");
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
  if (pinggy) keyDirectory = mkdtempSync(join(tmpdir(), "b2c-pinggy-"));
  tunnel = keyDirectory ? spawn("ssh", ["-F", "/dev/null", "-T", "-p", "443", "-o", "BatchMode=yes",
    "-o", "PreferredAuthentications=none", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10",
    "-o", "StrictHostKeyChecking=yes", "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "UserKnownHostsFile=" + verifyPinggyKey(keyDirectory), "-o", "ExitOnForwardFailure=yes",
    "-R", "0:127.0.0.1:" + address.port, "http@free.pinggy.io", "x:https"],
  {stdio: ["ignore", "pipe", "pipe"]}) : spawn(clientPath!, ["tunnel", "--no-autoupdate", "--protocol", "http2",
    "--url", localOrigin], {stdio: ["ignore", "pipe", "pipe"]});
  const origin = await tunnelOrigin(tunnel);
  externalOrigin = origin;
  console.info(JSON.stringify({revision, issuedHost: new URL(origin).hostname}));
  let ready = false;
  let lastStatus: number | undefined;
  for (let n = 0; n < 18 && !ready; n++) {
    const response = await probe(origin, "/readyz").catch(() => null);
    lastStatus = response?.status;
    ready = response?.status === 401 && response.headers.get("x-b2c-fixture") === fixtureId;
    await response?.body?.cancel();
    if (!ready) await delay(2000);
  }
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
      console.info(JSON.stringify({revision, ingress: pinggy ? "pinggy-free" : "cloudflare-quick-tunnel",
        host: new URL(externalOrigin).hostname, externalChecksPassed: passed, retiredStatus,
        checkedAtUtc: new Date().toISOString()}));
      assert.ok(retiredStatus, "protected_https_retirement_not_confirmed");
    }
  }
}
