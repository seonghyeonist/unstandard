// Run from a trusted creator, never from the app. A timeout is ambiguous.
// Read status with a fresh nonce before making another decision.
import {createHmac, randomBytes, timingSafeEqual} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";

const {CF_RETIREMENT_TOKEN: token, CF_RETIREMENT_ACCOUNT: account,
  CF_RETIREMENT_QUEUE: queue, CF_RETIREMENT_REPLIES: replies,
  REHEARSAL_ID: run, CONTROL_KEY: key} = process.env;
const action = process.argv[2];
if (![account, queue, replies, run].every(x => /^[a-f0-9]{32}$/.test(x)) ||
    !token || !/^[a-f0-9]{64}$/.test(key) || !["arm", "finish", "status"].includes(action)) {
  throw Error("invalid_retirement_command");
}
const sign = data => createHmac("sha256", key).update(data).digest();
const id = randomBytes(16).toString("hex");
const start = Date.now();
const until = start + 110000;
const signature = sign(JSON.stringify([run, id, action, until])).toString("base64");
const api = (path, body) => fetch("https://api.cloudflare.com/client/v4/accounts/" + account + path, {
  method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20000),
  headers: {authorization: "Bearer " + token, "content-type": "application/json"},
  body: body && JSON.stringify(body),
});
const sent = await api("/queues/" + queue + "/messages", {
  content_type: "json", body: {run, id, action, until, signature},
});
if (!sent.ok || (await sent.json()).success !== true) throw Error("command_unconfirmed");

while (Date.now() < until) {
  await sleep(4000);
  const reply = await api("/storage/kv/namespaces/" + replies + "/values/" + id);
  if (reply.status === 404) continue;
  if (!reply.ok) throw Error("reply_unavailable");
  const {payload, signature: tag} = await reply.json();
  const mac = Buffer.from(tag, "base64");
  if (mac.length !== 32 || !timingSafeEqual(sign(payload), mac)) throw Error("unsigned_reply");
  const data = JSON.parse(payload);
  if (data.id !== id || data.run !== run || !Number.isSafeInteger(data.at) ||
      data.at < start - 5000 || data.at > until || Date.now() > until ||
      !data.result || ["unconfirmed", "rejected"].includes(data.result.state)) {
    throw Error("command_unconfirmed");
  }
  console.log(payload);
  process.exit(0);
}
throw Error("reply_timeout");
