// One synthetic rehearsal. Only the destination job's ephemeral public key can
// authenticate requests. The encrypted archive never enters Actions artifacts.
import {spawnSync} from "node:child_process";
import {createReadStream, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {pipeline} from "node:stream/promises";

const [dir, run] = process.argv.slice(2);
const seen = new Set();
const paths = new Set(["/images", "/replay-1", "/config-78", "/done"]);
const server = createServer(async (req, res) => {
  res.setHeader("cache-control", "no-store");
  const path = req.url;
  const proof = req.headers["x-proof"];
  if (!paths.has(path) || req.method !== (path === "/images" ? "GET" : "POST") ||
      typeof proof !== "string" || !/^[A-Za-z0-9+/=]{1,1024}$/.test(proof)) return res.writeHead(403).end();
  writeFileSync(dir + "/proof", Buffer.from(proof, "base64"));
  const result = spawnSync("ssh-keygen", ["-Y", "verify", "-f", dir + "/signers",
    "-I", "target", "-n", "b2c-rehearsal", "-s", dir + "/proof"], {input: run + path});
  if (result.status !== 0) return res.writeHead(403).end();
  if (path === "/images") {
    res.setHeader("content-type", "application/octet-stream");
    try { await pipeline(createReadStream(dir + "/pair.age"), res); } catch { res.destroy(); }
    return;
  }
  if (path === "/done") {
    if (seen.size !== 2) return res.writeHead(409).end();
    res.on("finish", () => writeFileSync(dir + "/done", "ok"));
  } else {
    if (seen.has(path)) return res.writeHead(208).end();
    seen.add(path);
    console.log(JSON.stringify({alert: "payment_worker_failed", exit: path === "/replay-1" ? 1 : 78,
      replay: path === "/replay-1", received: new Date().toISOString()}));
  }
  res.writeHead(204).end();
});
server.listen(19841, "127.0.0.1");
