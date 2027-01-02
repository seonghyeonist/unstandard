// This gateway can only request three read-only probes, never a webhook,
// user input, cookies, application content or a provider call.
import {createServer} from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import {writeFileSync} from "node:fs";

const [ip, origin, revision, flag] = process.argv.slice(2);
const key = process.env.PROBE_KEY;
if (!/^172\.(1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/.test(ip) ||
    !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(origin) || !/^[a-f0-9]{64}$/.test(key)) process.exit(1);
const auth = "Basic " + Buffer.from("b2c:" + key).toString("base64");
const server = createServer(async (req, res) => {
  if (req.method !== "GET" || !["/healthz", "/readyz", "/api/b2c/me/card"].includes(req.url))
    return res.writeHead(404).end();
  try {
    const r = await fetch("http://" + ip + ":8080" + req.url, {redirect: "error",
      headers: req.headers.authorization === auth ? {authorization: auth} : {}, signal: AbortSignal.timeout(3000)});
    const headers = {"cache-control": "no-store"};
    if (r.headers.has("x-b2c-revision")) headers["x-b2c-revision"] = r.headers.get("x-b2c-revision");
    res.writeHead(r.status, headers).end();
    await r.body?.cancel();
  } catch { res.writeHead(502).end(); }
});
server.listen(19842, "127.0.0.1");
const probe = (path, access = false) => fetch(origin + path, {headers: access ? {authorization: auth} : {},
  signal: AbortSignal.timeout(5000), redirect: "error"});
try {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const r = await probe("/healthz").catch(() => null);
    if (r?.status === 204 && r.headers.get("x-b2c-revision") === revision) {
      if ((await probe("/readyz")).status !== 401 || (await probe("/readyz", true)).status !== 204 ||
          (await probe("/api/b2c/me/card", true)).status !== 401) throw Error("unexpected status");
      console.log("external HTTPS 204/401/204/401", revision);
      writeFileSync(flag, "ok", {flag: "wx"});
      break;
    }
    await delay(1500);
  }
} catch { process.exitCode = 1; }
finally { server.close(); }
