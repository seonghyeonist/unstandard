import test from "node:test";
import assert from "node:assert/strict";
import {createServer, request} from "node:http";
import {once} from "node:events";
import {ingress} from "../ops/recovery/ingress.mjs";

test("control ingress pins release, rejects spoofing and strips caller-controlled forwarding headers",async t=>{
  const host="unstandard-control-abcdefgh.onrender.com", origin="https://"+host;
  const rev="f".repeat(40);
  const env={RENDER_EXTERNAL_HOSTNAME:host,RENDER_EXTERNAL_URL:origin,CONTROL_ORIGIN:origin,CONTROL_REVISION:rev,
    RECOVERY_LINEAGE:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",RECOVERY_ADMISSION_TOKEN:"a".repeat(64),
    RECOVERY_OPERATOR_TOKEN:"b".repeat(64),RECOVERY_VERIFIER_TOKEN:"c".repeat(64),RECOVERY_MAINTENANCE_TOKEN:"d".repeat(64)};
  let calls=0;
  const inner=createServer((req,res)=>{
    assert.equal(req.headers.host,host);
    assert.equal(req.headers["x-forwarded-for"],undefined);
    assert.equal(req.headers.cookie,undefined);
    calls++;
    res.writeHead(200).end("{}");
  }).listen(0,"127.0.0.1");
  await once(inner,"listening");
  t.after(()=>inner.close());
  assert.throws(()=>ingress(env,1,"e".repeat(40)));
  assert.throws(()=>ingress({...env,RECOVERY_VERIFIER_TOKEN:env.RECOVERY_ADMISSION_TOKEN},1,rev));
  const edge=ingress(env,inner.address().port,rev).listen(0,"127.0.0.1");
  await once(edge,"listening");
  t.after(()=>edge.close());
  const call=(headers={},path="/write-admission",method="GET")=>new Promise((resolve,reject)=>{
    const r=request({host:"127.0.0.1",port:edge.address().port,method,path,headers:{
      host,"x-forwarded-proto":"https","x-forwarded-for":"malicious",cookie:"ignore",
      authorization:"Bearer "+env.RECOVERY_ADMISSION_TOKEN,...headers}},res=>{
      res.resume();resolve(res.statusCode);
    });
    r.on("error",reject);r.end();
  });
  for(const bad of [{origin:origin+"/"},{host:host+":443"},{"x-forwarded-proto":"http"},
    {authorization:"Bearer "+env.RECOVERY_OPERATOR_TOKEN},{origin:[origin,origin]}])
    assert.equal(await call(bad),403);
  assert.equal(await call({},"/acquire","POST"),403);
  assert.equal(await call({},"/write-admission?token=bad"),403);
  assert.equal(await call({},"/healthz"),204);
  assert.equal(await call({origin}),200);
  assert.equal(await call({authorization:"Bearer "+env.RECOVERY_OPERATOR_TOKEN},"/acquire","POST"),200);
  assert.equal(calls,2);
});
