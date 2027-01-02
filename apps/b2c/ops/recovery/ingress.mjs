// Render terminates TLS. This listener must never be exposed outside that ingress.
import {createServer,request} from "node:http";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import {timingSafeEqual} from "node:crypto";

const limit=640*1024;
export function ingress(env,port,revision) {
  const host=env.RENDER_EXTERNAL_HOSTNAME, origin=env.CONTROL_ORIGIN;
  const tokens=["MAINTENANCE","VERIFIER","OPERATOR","ADMISSION"].map(k=>env["RECOVERY_"+k+"_TOKEN"]);
  if (!/^unstandard-control-[a-z0-9-]{8,40}\.onrender\.com$/.test(host) ||
      origin!=="https://"+host || env.RENDER_EXTERNAL_URL!==origin ||
      !/^[a-f0-9]{40}$/.test(revision) || revision!==env.CONTROL_REVISION ||
      (env.RENDER_GIT_COMMIT && env.RENDER_GIT_COMMIT!==revision) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(env.RECOVERY_LINEAGE) ||
      new Set(tokens).size!==4 || tokens.some(x=>!/^[a-f0-9]{64}$/.test(x))) throw Error("control_config");
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    const deny=(status=403)=>res.writeHead(status,{Connection:"close"}).end();
    const h=req.headers;
    if (h.host!==host || h["x-forwarded-proto"]!=="https" ||
        ["host","authorization","origin","x-forwarded-proto"].some(k=>req.headersDistinct[k]?.length>1) ||
        (h.origin!==undefined && h.origin!==origin)) return deny();
    if (req.url==="/healthz" && req.method==="GET")
      return res.writeHead(204,{"X-Control-Revision":revision}).end();
    const read=req.method==="GET" && req.url==="/write-admission";
    const write=req.method==="POST" && /^\/(acquire|publish|check|transition|release)$/.test(req.url);
    const candidate=h.authorization;
    if ((!read && !write) || !/^Bearer [0-9a-f]{64}$/.test(candidate) ||
        !(read?tokens.slice(-1):tokens.slice(0,3)).some(x=>timingSafeEqual(Buffer.from(candidate.slice(7)),Buffer.from(x))))
      return deny();
    if (+h["content-length"]>limit) return deny(413);
    try {
      const chunks=[];
      let size=0;
      for await(const b of req) {
        size+=b.length;
        if (size>limit || read) return deny(413);
        chunks.push(b);
      }
      const proxy=request({host:"127.0.0.1",port,path:req.url,method:req.method,agent:false,
        headers:{host,authorization:candidate,"x-forwarded-proto":"https","content-length":size},
        signal:AbortSignal.timeout(16000)},reply=>{
        reply.on("error",()=>res.destroy());
        res.writeHead(reply.statusCode,{"Content-Type":"application/json"});
        reply.pipe(res);
      });
      proxy.on("error",()=>res.headersSent?res.destroy():deny(503));
      proxy.end(Buffer.concat(chunks));
    } catch { if(!res.headersSent) deny(503); }
  });
}

if(import.meta.main) {
  try {
    const env=process.env, port=Number(env.PORT);
    if(!Number.isInteger(port)||port<1024||port>65535) throw Error();
    const {gateway}=await import("./gateway.mjs");
    const local=gateway(env).listen(0,"127.0.0.1");
    await once(local,"listening");
    const edge=ingress(env,local.address().port,readFileSync("/app/revision","utf8"));
    edge.listen(port,"0.0.0.0");
    await once(edge,"listening");
    const stop=()=>edge.close(()=>local.close());
    process.once("SIGTERM",stop);
    process.once("SIGINT",stop);
  } catch { console.error("control_start_failed");process.exit(1); }
}
