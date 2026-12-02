import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

const backend = new URL(process.argv[2] ?? "");
const revision = process.env.GITHUB_SHA ?? "";
const key = process.env.SMOKE_KEY ?? "";
if (backend.protocol !== "http:" || backend.hostname !== "127.0.0.1" || backend.href !== backend.origin + "/" ||
    !/^[0-9a-f]{40}$/.test(revision) || !/^[0-9a-f]{64}$/.test(key)) {
  throw new Error("The TLS rehearsal requires a loopback backend, revision and fixture key");
}

const dir = await mkdtemp(join(tmpdir(), "b2c-release-tls-"));
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
  {stdio: "ignore"});
  const cert = await readFile(join(dir, "cert.pem"));
  const privateKey = await readFile(join(dir, "key.pem"));
  const edge = createServer({key: privateKey, cert, minVersion: "TLSv1.2"}, async (incoming, res) => {
    try {
      const target = new URL(incoming.url ?? "/", backend);
      if (target.origin !== backend.origin) { res.writeHead(400).end(); return; }
      const response = await fetch(target, {method: incoming.method, redirect: "manual", signal: AbortSignal.timeout(5_000),
        headers: incoming.headers.authorization ? {authorization: incoming.headers.authorization} : {}});
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(502).end();
    }
  });
  edge.listen(0, "127.0.0.1");
  await once(edge, "listening");
  try {
    const address = edge.address();
    assert.ok(address && typeof address === "object");
    const base = "https://127.0.0.1:" + address.port;
    function probe(path: string, authorized = false, method = "GET") {
      return new Promise<{status?: number; headers: Record<string, string | string[] | undefined>; body: string}>((resolve, reject) => {
        const req = request(base + path, {ca: cert, method,
          headers: authorized ? {authorization: "Basic " + Buffer.from("b2c:" + key).toString("base64")} : {}}, (res) => {
          let body = "";
          res.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
          res.once("end", () => resolve({status: res.statusCode, headers: res.headers, body}));
          res.once("error", reject);
        });
        req.setTimeout(5_000, () => req.destroy(new Error("tls_rehearsal_timeout")));
        req.once("error", reject);
        req.end();
      });
    }
    const health = await probe("/healthz");
    assert.equal(health.status, 204);
    assert.equal(health.headers["x-b2c-revision"], revision);
    assert.equal((await probe("/readyz")).status, 401);
    const unready = await probe("/readyz", true);
    assert.equal(unready.status, 503); // The image smoke intentionally has no reachable database.
    assert.equal(unready.body, "");
    for (const path of ["/", "/?sample=1&lang=ko", "/checkout", "/card", "/invite", "/pair"]) {
      assert.equal((await probe(path)).status, 401);
      const protectedPage = await probe(path, true);
      assert.equal(protectedPage.status, 200);
      assert.match(String(protectedPage.headers["cache-control"]), /no-store/);
    }
    const sample = await probe("/?sample=1&lang=ko", true);
    assert.match(sample.body, /<html lang="ko">/);
    assert.match(String(sample.headers["content-security-policy"]), /connect-src 'none'/);
    assert.equal((await probe("/api/b2c/me/card", true)).status, 401);
    assert.equal((await probe("/api/b2c/me/ai", true)).status, 404);
    assert.equal((await probe("/api/b2c/test/paid", true, "POST")).status, 404);
    console.info(JSON.stringify({revision, ingress: "loopback-tls", protectedPages: 6, aiOff: true, syntheticPaidAbsent: true}));
  } finally {
    edge.closeAllConnections();
    await new Promise<void>((resolve) => edge.close(() => resolve()));
  }
} finally {
  await rm(dir, {recursive: true, force: true});
}
