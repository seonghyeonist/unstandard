import assert from "node:assert/strict";
import {execFileSync, spawn, type ChildProcess} from "node:child_process";
import {randomBytes, randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "node:http";
import {readPrivateReceipt} from "./private-recovery-receipt.mts";
import {setTimeout as delay} from "node:timers/promises";
import {connectDatabase, databaseTarget} from "../db/client.mts";
import {createRuntime} from "../server/runtime.mts";
import {hasSandboxAccess, sandboxAuthChallenge} from "../server/sandbox-access.mts";

import {createAppHandler} from "../server/http.mts";
import {createRepository} from "../server/repository.mts";
import {createPayments} from "../server/payments.mts";
import {createPaymentHandler} from "../server/payment-http.mts";
import {SyntheticPaymentProvider} from "../server/payment-provider.mts";
import {runPaymentJobs} from "../server/payment-worker.mts";
import {runPersonalCardJobs} from "../server/personal-card-worker.mts";
import {createMailSink} from "../server/mail-delivery.mts";
import {mailbox} from "../server/support.mts";
import {controlTrustFromEnv, mailClaim, openControl} from "./control-client.mts";
import {recoveryScope, oneRecoveryMail, privateMailOrigin} from "./private-recovery-mail.mts";
import {privateResendScope} from "./private-resend-scope.mts";
import {readSessionCookie} from "../server/session.mts";

// Only installed behind the per-run Basic gate. Neither route receives provider credentials.
let recoveryHandler: ReturnType<typeof createAppHandler> | undefined;
const requestPath = "/api/b2c/recovery/request";
const claimPath = "/api/b2c/recovery/claim";
const cardPath = "/api/b2c/me/card";
const recoveryRoutes = new Set(["POST " + requestPath, "POST " + claimPath,
  "GET " + cardPath, "GET /recover?lang=ko"]);

async function verifyRecovery(origin: string) {
  const {db, pool: isolated} = connectDatabase({B2C_DATABASE_URL: database.value});
  let stage = "seed";
  try {
    const provider = new SyntheticPaymentProvider(randomUUID(), () => new Date());
    const email = privateInbox ?? "buyer@example.invalid";
    let advanceMs = 0;
    const payment = createPayments(db, provider, randomBytes(32).toString("hex"), origin,
      () => new Date(Date.now() + advanceMs));
    const repo = createRepository(db);
    const owner = randomBytes(32).toString("hex");
    const order = await payment.createOrder(randomUUID(), owner, "ko");
    const tx = await provider.getTransaction(order.transactionId!);
    provider.emails.set("fixture", email);
    Object.assign(tx, {customerId: "fixture", status: "completed", paidAt: new Date(), settlementEmail: email});
    await payment.ingest({id: randomUUID(), type: "transaction.completed", occurredAt: new Date(), payment: tx});
    const buyer = await payment.claim(order.id, owner);
    if (buyer.status !== 200) throw new Error();
    const digest = readSessionCookie(buyer.cookie);
    if (!digest) throw new Error();
    stage = "card";
    const queued = await repo.access(digest, {type: "card_input", input: {
      event: "meeting", request: "reschedule", concession: "later", waitHours: 2,
      tone: "warm", locale: "ko", timeZone: "Asia/Seoul", stopContact: false,
    }});
    assert.equal(queued.status, 202);
    await runPersonalCardJobs(db);
    const original = await repo.access(digest, {type: "card"});
    assert.equal(original.status, 200);
    const messages: string[] = [];
    let mockPurchases = 0;
    let providerReceiptId: string | undefined;
    const adapter = await createMailSink({
      B2C_PAYMENT_MODE: "sandbox", B2C_ORIGIN: origin, B2C_TEST_MAIL_TRANSPORT: "resend-recovery",
      B2C_TEST_MAIL_FROM: privateMail ? privateSender : "sender@example.invalid", B2C_TEST_INBOX: email,
      B2C_TEST_RESEND_KEY: privateMail ? process.env.B2C_TEST_RESEND_KEY : "dummy",
    }, false, privateMail ? fetch : async (url, init) => {
      if (url !== "https://api.resend.com/emails" || init?.method !== "POST") throw new Error();
      const body = JSON.parse(String(init.body));
      if (body.to.length !== 1 || body.to[0] !== email) throw new Error();
      if (body.subject === "[UNSTANDARD TEST] 접근 복구") messages.push(body.text);
      else if (body.subject === "[UNSTANDARD TEST] 구매 확인") mockPurchases++;
      else throw new Error();
      return Response.json({id: randomUUID()});
    }, privateMail ? id => {
      if (providerReceiptId !== undefined) throw new Error("duplicate_provider_receipt");
      providerReceiptId = id;
      // Preserve a known provider receipt even if later app assertions fail.
      console.info(JSON.stringify({revision, resendAccepted: 1, providerReceiptId}));
    } : undefined);
    // Re-check the independently signed OAuth deadline after the durable one-send
    // claim. A stale hold must burn the attempt but never send or retry.
    const guardedAdapter: typeof adapter = message => {
      providerScope?.assertSendAllowed?.();
      return adapter(message);
    };
    const onceOnly = privateMail ? oneRecoveryMail(email, guardedAdapter, reservePrivateMail!) : undefined;
    const sink = onceOnly?.sink ?? adapter;
    recoveryHandler = createAppHandler(repo, origin, {payment: createPaymentHandler(payment, origin), checkoutPaused: true});
    const call = (path: string, data?: object, cookie?: string, source = origin) =>
      fetch(origin + path, {redirect: "error", signal: AbortSignal.timeout(6000),
        method: data ? "POST" : "GET", body: data ? JSON.stringify(data) : undefined,
        headers: {authorization: auth, ...(data ? {"content-type": "application/json", origin: source} : {}),
          ...(cookie ? {cookie} : {})}});
    stage = "gate";
    assert.equal((await probe(origin, requestPath, false, "POST")).status, 401);
    assert.equal((await call(requestPath, {email}, undefined, "https://example.invalid")).status, 403);
    assert.equal((await call(cardPath)).status, 401);
    stage = "request";
    assert.equal((await call(requestPath, {email})).status, 202);
    assert.equal((await call(requestPath, {email})).status, 202);
    stage = "worker";
    const work = await runPaymentJobs(db, payment, sink);
    assert.equal(work.retryable + work.exhausted, 0);
    if (onceOnly) {
      assert.deepEqual(onceOnly.counts(), {attempts: 1, accepted: 1});
      assert.ok(providerReceiptId, "provider_receipt_missing");
    }
    else {
      assert.equal(messages.length, 1);
      assert.equal(mockPurchases, 1);
    }
    stage = "message";
    if (privateMail) console.info(JSON.stringify({revision, resendAccepted: 1, providerReceiptId, waitingForPrivateInboxReceipt: true}));
    const link = new URL(privateMail ? await readPrivateReceipt(process.stdin) : messages[0].trim().split("\n").at(-1)!);
    if (link.username || link.password || link.origin !== origin || link.pathname + link.search !== "/recover?lang=ko" ||
        !/^#token=[a-zA-Z0-9_-]{43}$/.test(link.hash)) throw new Error();
    assert.equal((await call(link.pathname + link.search)).status, 200);
    const payload = {token: link.hash.slice(7)};
    stage = "consume";
    const attempts = await Promise.all([call(claimPath, payload), call(claimPath, payload)]);
    const [first, second] = attempts.sort((a, b) => a.status - b.status);
    assert.equal(second.status, 404);
    assert.ok(!second.headers.has("set-cookie"));
    assert.equal(first.status, 200);
    assert.ok((await first.json()).roomId === buyer.roomId);
    const cookie = first.headers.get("set-cookie");
    if (!cookie || !cookie.includes("Secure") || !cookie.includes("HttpOnly")) throw new Error();
    stage = "access";
    const card = await call(cardPath, undefined, cookie.split(";")[0]);
    assert.equal(card.status, 200);
    assert.deepEqual(await card.json(), JSON.parse(JSON.stringify(original.body)));
    stage = "replay";
    const replay = await call(claimPath, payload);
    assert.equal(replay.status, 404);
    assert.ok(!replay.headers.has("set-cookie"));
    assert.equal((await call(cardPath)).status, 401);
    stage = "expiry";
    assert.equal((await call(requestPath, {email})).status, 202);
    let expiryLink: string | undefined;
    if (privateMail) {
      // The second token is captured locally, never sent to Resend or printed.
      // Test expiry through the same protected endpoint with the fixture clock.
      const expiryWork = await runPaymentJobs(db, payment, async message => {
        if (message.kind !== "recovery" || message.to !== email || expiryLink !== undefined)
          throw new Error("private_expiry_capture_scope_invalid");
        expiryLink = message.url;
      });
      assert.equal(expiryWork.retryable + expiryWork.exhausted, 0);
      assert.deepEqual(onceOnly!.counts(), {attempts: 1, accepted: 1});
      assert.ok(expiryLink, "private_expiry_capture_missing");
    } else {
      await runPaymentJobs(db, payment, sink);
      assert.equal(messages.length, 2);
      expiryLink = messages[1].trim().split("\n").at(-1)!;
    }
    const next = new URL(expiryLink);
    if (next.username || next.password || next.origin !== origin || next.pathname + next.search !== "/recover?lang=ko" ||
        !/^#token=[a-zA-Z0-9_-]{43}$/.test(next.hash) || next.hash === link.hash) throw new Error();
    advanceMs = 15 * 60_000 + 1;
    const expired = await call(claimPath, {token: next.hash.slice(7)});
    assert.equal(expired.status, 404);
    assert.ok(!expired.headers.has("set-cookie"));
    if (privateMail) {
      console.info(JSON.stringify({revision, transport: "resend", resendAccepted: 1, providerReceiptId,
        privateReceiptClaimVerified: true, simultaneousClaims: [200, 404], replay: 404, sameCard: true,
        expiredAfter15m: 404, expiry: "same-fixture-clock-advanced-local-capture"}));
      return;
    }
    console.info(JSON.stringify({revision, transport: "in-memory-resend-mock", externalDelivery: false,
      initialRequests: 2, initialMessages: 1, simultaneousClaims: [200, 404], expiredAfter15m: 404, wrongOrigin: 403, claim: 200, sameCard: true, replay: 404, anonymous: 401}));
  } catch (error) {
    // Assertion diffs, request bodies and provider exceptions can contain bearer material.
    const status = error instanceof assert.AssertionError && typeof error.actual === "number" ? error.actual : undefined;
    throw new Error("recovery_fixture_failed:" + stage + ":" + (status ?? "redacted"));
  } finally {
    recoveryHandler = undefined;
    await isolated.end();
  }
}

const database = databaseTarget();
const revision = process.env.GITHUB_SHA ?? "";
const pinggy = process.env.B2C_PINGGY_FREE === "1";
const localhostRun = process.env.B2C_LOCALHOST_RUN === "1";
const clientPath = process.env.B2C_CLOUDFLARED;
const privateMail = process.argv.length === 3 && process.argv[2] === "--private-resend-recovery";
const privateInbox = privateMail ? mailbox(process.env.B2C_TEST_INBOX) : undefined;
const privateSender = privateMail ? mailbox(process.env.B2C_TEST_MAIL_FROM) : undefined;
const privatePort = Number(process.env.B2C_PRIVATE_RECOVERY_PORT ?? "0");
if (!privateMail && process.env.B2C_TEST_RESEND_KEY) throw new Error("real_mail_key_forbidden_in_mock_fixture");
if (process.argv.length !== (privateMail ? 3 : 2)) throw new Error("invalid_recovery_fixture_arguments");
if (privateMail && (process.env.CI || process.env.GITHUB_ACTIONS || process.stdin.isTTY ||
    !privateInbox || !privateSender || !process.env.B2C_TEST_RESEND_KEY ||
    process.env.B2C_TEST_INBOX !== privateInbox || process.env.B2C_TEST_MAIL_FROM !== privateSender ||
    process.env.B2C_PRIVATE_RECOVERY_CONFIRM !== "single-recovery-email-to-approved-inbox" ||
    process.env.B2C_PAYMENT_MODE !== "sandbox" ||
    process.env.B2C_PRIVATE_MAIL_LEDGER_CONFIRM !== "same-private-durable-run-ledger" ||
    Object.keys(process.env).some(key => key.startsWith("B2C_LIVE_") || key.startsWith("B2C_POLAR_")) ||
    !Number.isInteger(privatePort) || privatePort < 1024 || privatePort > 65535)) {
  throw new Error("private_recovery_mail_preflight_failed");
}
const providerScope = privateMail ? privateResendScope(process.env) : undefined;
const configuredOrigin = providerScope ? privateMailOrigin(providerScope.origin) : undefined;
const controlUrl = process.env.B2C_MAIL_CONTROL_URL;
const controlHost = process.env.B2C_MAIL_CONTROL_HOST;
const controlTrust = privateMail ? controlTrustFromEnv(process.env, "B2C_MAIL_CONTROL_") : undefined;
if (controlTrust && (!controlUrl || !controlHost)) throw Error("private_mail_control_invalid");
if (privateMail && (!controlUrl || !controlHost || process.env.B2C_PRIVATE_MAIL_LEDGER !== undefined ||
    !/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(configuredOrigin!))) throw Error("private_mail_control_invalid");
const mailScope = providerScope ? {
  runId:providerScope.runId, origin:configuredOrigin!, inbox:privateInbox!, sender:privateSender!, revision,
} : undefined;
const reservePrivateMail = mailScope
  ? mailClaim(mailScope.runId, recoveryScope(mailScope).trimEnd(), () => openControl(controlUrl!, controlHost!, "v12_mail", controlTrust))
  : undefined;
if (!database.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback" ||
    [Boolean(clientPath), pinggy, localhostRun].filter(Boolean).length !== (privateMail ? 0 : 1) || !/^[0-9a-f]{40}$/.test(revision)) {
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
  if (recoveryHandler && recoveryRoutes.has(req.method + " " + req.url)) {
    void recoveryHandler(req, res);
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
  if (privateMail && (await pool.query("select 1 from b2c.orders limit 1")).rowCount !== 0) {
    throw new Error("private_recovery_mail_requires_empty_fixture");
  }
  server.listen(privateMail ? privatePort : 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const localOrigin = "http://127.0.0.1:" + address.port;
  await verifyIngress(localOrigin);
  console.info(JSON.stringify({revision, ingress: "loopback", protectedPages: pages.length, writesBlocked: true}));
  if (!privateMail) {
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
  }
  const origin = configuredOrigin ?? await tunnelOrigin(tunnel!);
  if (!privateMail) externalOrigin = origin;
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
  if (clientPath || privateMail) await verifyRecovery(origin);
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
    if (privateMail) console.info(JSON.stringify({revision, privateLoopbackClosed: true, providerTeardownRequired: true}));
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
