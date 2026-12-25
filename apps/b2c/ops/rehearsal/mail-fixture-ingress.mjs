// Dedicated synthetic mail fixture edge; never used by the product or controller.
import {createServer, request} from "node:http";
import {once} from "node:events";
import {readFileSync} from "node:fs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const revisionPattern = /^[a-f0-9]{40}$/;
const serviceId = /^srv-[a-z0-9]+$/;
const bodyLimit = 8192;
const paths = new Set([
  "GET /", "GET /?sample=1&lang=ko", "GET /card", "GET /invite", "GET /pair",
  "GET /readyz", "GET /recover?lang=ko", "GET /api/b2c/me/card",
  "GET /checkout", "GET /api/b2c/me/ai", "POST /api/b2c/webhooks/polar",
  "POST /api/b2c/recovery/request", "POST /api/b2c/recovery/claim",
]);
const forbidden = /^(?:B2C_(?:LIVE_|POLAR_|TEST_RESEND_KEY$|CLOUDFLARED$|PINGGY_FREE$|LOCALHOST_RUN$|LOCAL_MAIL_SINK$)|CI$|GITHUB_ACTIONS$)/;

export function mailFixtureTarget(env, revision) {
  const run = env.B2C_PRIVATE_MAIL_RUN_ID ?? "";
  const host = "unstandard-rehearsal-" + run.replaceAll("-", "") + ".onrender.com";
  const origin = "https://" + host;
  const port = Number(env.PORT), loopback = Number(env.B2C_PRIVATE_RECOVERY_PORT);
  if (env.RENDER !== "true" || !serviceId.test(env.RENDER_SERVICE_ID ?? "") ||
      env.RENDER_SERVICE_ID !== env.B2C_PRIVATE_EXPECT_SERVICE_ID ||
      !uuid.test(run) || env.RENDER_EXTERNAL_HOSTNAME !== host ||
      env.RENDER_EXTERNAL_URL !== origin || env.B2C_ORIGIN !== origin ||
      !revisionPattern.test(revision ?? "") || env.GITHUB_SHA !== revision ||
      (env.RENDER_GIT_COMMIT && env.RENDER_GIT_COMMIT !== revision) ||
      !Number.isInteger(port) || port < 1024 || port > 65535 ||
      !Number.isInteger(loopback) || loopback < 1024 || loopback > 65535 || port === loopback ||
      port === 5432 || loopback === 5432 || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      env.B2C_DATABASE_URL !== "postgresql://postgres@127.0.0.1:5432/unstandard_b2c" ||
      env.B2C_DB_FIXTURES !== "disposable-loopback" || env.B2C_PAYMENT_MODE !== "sandbox" ||
      env.B2C_AI_ENABLED !== "false" || Object.keys(env).some(name => forbidden.test(name)))
    throw Error("mail_fixture_config_invalid");
  return {host, origin, port, loopback};
}

// Preserve precisely the fixture's protected request/response headers. Never
// log mail, token, Basic proof, Cookie, request body, or provider credentials.
export function mailFixtureIngress(env, revision) {
  const {host, origin, loopback} = mailFixtureTarget(env, revision);
  return createServer({requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192}, async (req, res) => {
    const deny = (status) => {
      if (!res.headersSent) res.writeHead(status, {"Cache-Control":"no-store", Connection:"close"}).end();
      else res.destroy();
    };
    const h = req.headers;
    const duplicate = ["host","origin","authorization","cookie","x-forwarded-proto",
      "content-type","content-length","transfer-encoding"].some(k => req.headersDistinct[k]?.length > 1);
    if (duplicate || h.host !== host || h["x-forwarded-proto"] !== "https" ||
        (h.origin !== undefined && h.origin !== origin)) return deny(403);
    if (req.method === "GET" && req.url === "/healthz" &&
        h["transfer-encoding"] === undefined && !Number(h["content-length"] ?? 0))
      return res.writeHead(204, {"Cache-Control":"no-store", "X-Mail-Fixture-Revision":revision}).end();
    if (!paths.has(req.method + " " + req.url)) return deny(404);
    if (h["transfer-encoding"] !== undefined) return deny(400);
    const claimed = Number(h["content-length"] ?? 0);
    if (!Number.isSafeInteger(claimed) || claimed < 0 || claimed > bodyLimit ||
        (req.method === "GET" && claimed !== 0)) return deny(413);
    if (claimed && (h["content-type"] !== "application/json" || h.origin !== origin))
      return deny(403);
    try {
      const chunks = [];
      let size = 0;
      for await (const bytes of req) {
        size += bytes.length;
        if (size > bodyLimit || size > claimed) return deny(413);
        chunks.push(bytes);
      }
      if (size !== claimed) return deny(400);
      const headers = {host, "x-forwarded-proto":"https", "content-length":size};
      for (const name of ["origin","authorization","cookie","content-type"])
        if (typeof h[name] === "string") headers[name] = h[name];
      const proxy = request({host:"127.0.0.1",port:loopback,path:req.url,method:req.method,agent:false,
        headers,signal:AbortSignal.timeout(12000)}, reply => {
        reply.on("error",()=>res.destroy());
        const out = {"Cache-Control":"no-store"};
        for (const name of ["content-type","set-cookie","www-authenticate","x-b2c-fixture","x-b2c-revision"])
          if (reply.headers[name] !== undefined) out[name]=reply.headers[name];
        res.writeHead(reply.statusCode ?? 503,out);
        reply.pipe(res);
      });
      proxy.on("error",()=>deny(503));
      proxy.end(Buffer.concat(chunks));
    } catch { deny(503); }
  });
}

if (import.meta.main) {
  try {
    const revision = readFileSync("/app/revision","utf8");
    const config = mailFixtureTarget(process.env,revision);
    const edge = mailFixtureIngress(process.env,revision);
    edge.listen(config.port,"0.0.0.0");
    await once(edge,"listening");
    const stop=()=>{edge.closeAllConnections();edge.close();};
    process.once("SIGTERM",stop);
    process.once("SIGINT",stop);
  } catch { console.error("mail_fixture_edge_start_failed"); process.exit(1); }
}
