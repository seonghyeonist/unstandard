// Standalone controller process. Only a private TLS reverse proxy on this host
// may forward requests here. No provider key or product database is needed.
import {createPrivateKey,createPublicKey} from "node:crypto";
import {createServer} from "node:http";
import {controlTrustFromEnv,openControl} from "../../scripts/control-client.mts";
import {authorize} from "./pg-authority.mjs";

export function gateway(env, connect=openControl) {
  const origin=env.CONTROL_ORIGIN;
  if (!/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin) ||
      origin==="https://unstandard-b2c-p2.onrender.com" || env.B2C_DATABASE_URL ||
      env.B2C_TEST_RESEND_KEY || env.SYNTHETIC_RENDER_KEY || env.B2C_RECOVERY_LEDGER_KEY)
    throw Error("invalid_control_environment");
  const signing=createPrivateKey(env.CONTROL_SIGNING_KEY);
  const trusted=createPublicKey(env.CONTROL_VERIFY_KEY);
  if (signing.asymmetricKeyType!=="ed25519" || !createPublicKey(signing).equals(trusted))
    throw Error("invalid_control_keys");
  const host=new URL(origin).host, trust=controlTrustFromEnv(env);
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    let client;
    try {
      if (req.headers.host!==host || req.headers["x-forwarded-proto"]!=="https" ||
          !/^\/(acquire|publish|check|transition|release|write-admission)$/.test(req.url) ||
          !["GET","POST"].includes(req.method) || !/^Bearer [0-9a-f]{64}$/.test(req.headers.authorization??"")) {
        res.writeHead(403).end();
        return;
      }
      const chunks=[];
      let size=0;
      for await (const part of req) {
        size+=part.length;
        if (size>640*1024) { res.writeHead(413).end(); return; }
        chunks.push(part);
      }
      const request=new Request(origin+req.url,{method:req.method,
        headers:{authorization:req.headers.authorization},body:size?Buffer.concat(chunks):undefined});
      client=await connect(env.CONTROL_URL,env.CONTROL_HOST,"v12_gateway",trust);
      const reply=await authorize(client,env,request,signing,trusted);
      res.writeHead(reply.status,{"Content-Type":"application/json"}).end(await reply.text());
    } catch { res.writeHead(503).end(); }
    finally { await client?.end().catch(()=>{}); }
  });
}

if (import.meta.main) {
  try {
    const port=Number(process.env.CONTROL_PORT);
    if (!Number.isInteger(port) || port<1024 || port>65535) throw Error();
    gateway(process.env).listen(port,"127.0.0.1");
  } catch { console.error("control_start_failed"); process.exitCode=1; }
}
