import assert from "node:assert/strict";
import {X509Certificate} from "node:crypto";
import {execFileSync,spawnSync} from "node:child_process";
import {once} from "node:events";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Socket} from "node:net";
import test from "node:test";
import {connect,createServer,type PeerCertificate} from "node:tls";
import {controlTrustFromEnv, openControl, privateControlEndpoint} from "../scripts/control-client.mts";

// Disposable PUBLIC self-signed test CA; the private key was discarded.
// A fixed clock keeps the fixture independent of eventual certificate expiry.
const ca = `-----BEGIN CERTIFICATE-----
MIIBfTCCAS+gAwIBAgIUKeF7/JyC2SMy7Sj/32Is3mvmt6cwBQYDK2VwMCwxKjAo
BgNVBAMMIVVOU1RBTkRBUkQgc3ludGhldGljIFRFU1QgQ0Egb25seTAeFw0yNjEy
MjUwNTAyMjVaFw0zNjEyMjIwNTAyMjVaMCwxKjAoBgNVBAMMIVVOU1RBTkRBUkQg
c3ludGhldGljIFRFU1QgQ0Egb25seTAqMAUGAytlcAMhACLF09lIa7mjb1JfTHI7
nyCVCir50bstFWYbCI9koS6ro2MwYTAdBgNVHQ4EFgQUv37Hd/x+KFjdz8DU5ZJR
rElR1f4wHwYDVR0jBBgwFoAUv37Hd/x+KFjdz8DU5ZJRrElR1f4wDwYDVR0TAQH/
BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwBQYDK2VwA0EAHEthsHX/xh6AZX7fd7Pn
tERVDDC9sEjZL4RU2q5ue/F3LcvKmjM18/GjEreHREqsnPcVqAL3/kk0pIxs+7nI
Dg==
-----END CERTIFICATE-----`;
const now = Date.parse("2027-01-01T00:00:00Z");
const fingerprint = new X509Certificate(ca).fingerprint256.replaceAll(":", "").toLowerCase();
const host = "unstandard-control-db-a1b2c3d4-abcd";
const env = {RENDER: "true", RENDER_SERVICE_ID: "srv-fixture", CONTROL_TLS_MODE: "render-private-ca-v1",
  CONTROL_TLS_CA_FILE: "/etc/secrets/control-ca.pem", CONTROL_TLS_CA_SHA256: fingerprint};
const trust = controlTrustFromEnv(env)!;
const resolve = async (name: string) => {
  assert.equal(name, host);
  return [{address: "10.12.3.4", family: 4}];
};
const read = (name: string) => {
  assert.equal(name, trust.caFile);
  return ca;
};

test("Private control trust requires explicit mode, scoped runtime configuration and pinned CA", () => {
  assert.equal(controlTrustFromEnv({}), undefined);
  for (const patch of [{CONTROL_TLS_MODE: undefined}, {CONTROL_TLS_MODE: "external"},
    {CONTROL_TLS_CA_FILE: undefined}, {CONTROL_TLS_CA_FILE: "/arbitrary.pem"},
    {CONTROL_TLS_CA_SHA256: undefined}, {CONTROL_TLS_CA_SHA256: "short"}, {RENDER: undefined},
    {RENDER_SERVICE_ID: undefined}, {NODE_TLS_REJECT_UNAUTHORIZED: "0"}]) {
    assert.throws(() => controlTrustFromEnv({...env, ...patch}), /control_private_trust_invalid/);
  }
  assert.throws(() => controlTrustFromEnv({CONTROL_TLS_CA_FILE: trust.caFile}), /control_private_trust_invalid/);
  assert.deepEqual(controlTrustFromEnv({RENDER: "true", RENDER_SERVICE_ID: "srv-fixture",
    B2C_MAIL_CONTROL_TLS_MODE: env.CONTROL_TLS_MODE, B2C_MAIL_CONTROL_TLS_CA_FILE: env.CONTROL_TLS_CA_FILE,
    B2C_MAIL_CONTROL_TLS_CA_SHA256: fingerprint}, "B2C_MAIL_CONTROL_"), trust);
});

test("Private endpoint uses one checked private IP and exact original SAN/SNI with CA validation", async () => {
  const endpoint = await privateControlEndpoint(host, trust, resolve, read, now);
  assert.equal(endpoint.host, "10.12.3.4");
  assert.equal(endpoint.ssl.servername, host);
  assert.equal(endpoint.ssl.ca, ca);
  assert.equal(endpoint.ssl.rejectUnauthorized, true);
  const peer = (subjectaltname?: string) => ({subjectaltname, subject: {CN: host}} as PeerCertificate);
  assert.equal(endpoint.ssl.checkServerIdentity("ignored", peer("DNS:" + host)), undefined);
  for (const san of [undefined, "DNS:wrong", "DNS:*", "DNS:" + host + ".render.com"]) {
    assert.ok(endpoint.ssl.checkServerIdentity(host, peer(san)) instanceof Error);
  }
});

test("Private endpoint refuses nonprivate, mixed, IPv6 and ambiguous DNS and invalid hosts", async () => {
  for (const addresses of [[], [{address: "8.8.8.8", family: 4}], [{address: "127.0.0.1", family: 4}],
    [{address: "169.254.169.254", family: 4}], [{address: "172.32.0.1", family: 4}],
    [{address: "fd00::1", family: 6}], [{address: "10.1.0.1", family: 4}, {address: "8.8.8.8", family: 4}],
    [{address: "10.1.0.1", family: 4}, {address: "10.1.0.2", family: 4}]]) {
    await assert.rejects(privateControlEndpoint(host, trust, async () => addresses, read, now), /control_private_dns_invalid/);
  }
  for (const name of ["unstandard-control-db-a1b2c3d4-abcd.render.com", "127.0.0.1", "control", "unstandard-control-db-foo-abcd"]) {
    await assert.rejects(privateControlEndpoint(name, trust, resolve, read, now), /control_private_trust_invalid/);
  }
});

test("Private endpoint refuses wrong CA fingerprint, stale trust or PEM containing extra material", async () => {
  await assert.rejects(privateControlEndpoint(host, {...trust, caSha256: "a".repeat(64)}, resolve, read, now), /control_private_ca_invalid/);
  await assert.rejects(privateControlEndpoint(host, trust, resolve, read, Date.parse("2020-01-01")), /control_private_ca_invalid/);
  await assert.rejects(privateControlEndpoint(host, trust, resolve, read, Date.parse("2040-01-01")), /control_private_ca_invalid/);
  for (const value of ["not a certificate", ca + "\n" + ca, ca + "\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"]) {
    await assert.rejects(privateControlEndpoint(host, trust, resolve, () => value, now), /control_private_ca_invalid/);
  }
});

test("External mode cannot silently trust internal DNS; private mode cannot dial external host or URI overrides", async () => {
  const uri = (name: string) => "postgresql://synthetic_mail:dummy@" + name + ":5432/unstandard_control";
  await assert.rejects(openControl(uri(host), host, "v12_mail"), /control_target_invalid/);
  const external = "test-postgres.render.com";
  await assert.rejects(openControl(uri(external), external, "v12_mail", trust), /control_private_trust_invalid/);
  await assert.rejects(openControl(uri(host) + "?sslmode=disable", host, "v12_mail", trust), /control_target_invalid/);
  await assert.rejects(openControl(uri(host), external, "v12_mail", trust), /control_target_invalid/);
});

const openssl = spawnSync("openssl", ["version"], {stdio: "ignore"});

test("Loopback TLS actually verifies the pinned CA and explicit SAN, not just option shape", {
  skip: (openssl.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? "OpenSSL CLI unavailable" : false,
}, async () => {
  assert.equal(openssl.status, 0, "OpenSSL must run when present");
  const dir = mkdtempSync(join(tmpdir(), "control-private-tls-"));
  try {
    // Generate disposable test credentials in a private temp directory. The
    // production path is never initialized, and no private key is retained.
    const run = (...args: string[]) => execFileSync("openssl", args, {cwd: dir, stdio: "ignore", timeout: 10000});
    const root = (name: string) => run("req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", name + ".key", "-out", name + ".pem", "-days", "2", "-subj", "/CN=synthetic test CA " + name,
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
    const leaf = (name: string, rootName: string, serial: string, san?: string) => {
      run("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", name + ".key",
        "-out", name + ".csr", "-subj", "/CN=" + host, ...(san ? ["-addext", "subjectAltName=DNS:" + san] : []));
      run("x509", "-req", "-in", name + ".csr", "-CA", rootName + ".pem", "-CAkey", rootName + ".key",
        "-set_serial", serial, "-days", "1", "-copy_extensions", "copy", "-out", name + ".pem");
    };
    root("trusted");
    root("unrelated");
    leaf("good", "trusted", "1", host);
    leaf("wrong-san", "trusted", "2", "wrong.internal");
    leaf("cn-only", "trusted", "3");
    leaf("wrong-ca", "unrelated", "1", host);
    const caPem = readFileSync(join(dir, "trusted.pem"), "utf8");
    const sha = new X509Certificate(caPem).fingerprint256.replaceAll(":", "").toLowerCase();
    const endpoint = await privateControlEndpoint(host, {...trust, caSha256: sha}, resolve, () => caPem);
    // A mock RFC1918 DNS result establishes option construction only. Dial
    // loopback explicitly to test the actual Node TLS handshake; this is not
    // a Render network or PostgreSQL-provider test.
    assert.equal(endpoint.host, "10.12.3.4");
    for (const [name, expected] of [["good", true], ["wrong-san", false], ["cn-only", false], ["wrong-ca", false]] as const) {
      const sockets = new Set<Socket>();
      const server = createServer({cert: readFileSync(join(dir, name + ".pem")),
        key: readFileSync(join(dir, name + ".key"))}, socket => socket.end());
      server.on("tlsClientError", () => {});
      server.on("connection", socket => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      server.listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        const result = await new Promise<{ok: boolean; error?: string; code?: string}>((resolveResult, rejectResult) => {
          const socket = connect({host: "127.0.0.1", port: address.port, ...endpoint.ssl});
          const timeout = setTimeout(() => {
            socket.destroy();
            rejectResult(Error("fixture TLS handshake timeout"));
          }, 5000);
          socket.once("secureConnect", () => {
            clearTimeout(timeout);
            resolveResult({ok: socket.authorized});
            socket.end();
          });
          socket.once("error", (error: NodeJS.ErrnoException) => {
            clearTimeout(timeout);
            resolveResult({ok: false, error: error.message, code: error.code});
          });
        });
        assert.equal(result.ok, expected, name);
        if (name === "wrong-san" || name === "cn-only") assert.equal(result.error, "control_private_certificate_identity");
        if (name === "wrong-ca") assert.match(result.code ?? "", /^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN)$/);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>(done => server.close(() => done()));
      }
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
