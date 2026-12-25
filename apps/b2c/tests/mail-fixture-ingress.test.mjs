import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer, request} from "node:http";
import test from "node:test";
import {mailFixtureIngress,mailFixtureTarget} from "../ops/rehearsal/mail-fixture-ingress.mjs";

const run="11111111-1111-4111-8111-111111111111";
const host="unstandard-rehearsal-"+run.replaceAll("-","")+".onrender.com";
const origin="https://"+host, revision="a".repeat(40);
const env={
  RENDER:"true",RENDER_SERVICE_ID:"srv-test",B2C_PRIVATE_EXPECT_SERVICE_ID:"srv-test",
  B2C_PRIVATE_MAIL_RUN_ID:run,RENDER_EXTERNAL_HOSTNAME:host,RENDER_EXTERNAL_URL:origin,
  B2C_ORIGIN:origin,GITHUB_SHA:revision,PORT:"10000",B2C_PRIVATE_RECOVERY_PORT:"18080",
  B2C_DATABASE_URL:"postgresql://postgres@127.0.0.1:5432/unstandard_b2c",
  B2C_DB_FIXTURES:"disposable-loopback",B2C_PAYMENT_MODE:"sandbox",B2C_AI_ENABLED:"false",
};
const baseHeaders={host,"x-forwarded-proto":"https"};
const denied=[
  {B2C_ORIGIN:"https://unstandard.app"}, {RENDER_EXTERNAL_URL:"https://wrong.example.test"},
  {RENDER_SERVICE_ID:"srv-other"}, {B2C_PRIVATE_MAIL_RUN_ID:"invalid"},
  {B2C_DATABASE_URL:"postgresql://postgres@prod.example.test:5432/unstandard_b2c"},
  {B2C_PAYMENT_MODE:"live"}, {B2C_AI_ENABLED:"true"}, {CI:"false"}, {B2C_TEST_RESEND_KEY:"dummy-only"},
  {B2C_POLAR_ACCESS_TOKEN:"dummy-only"}, {NODE_TLS_REJECT_UNAUTHORIZED:"0"},
  {PORT:"5432"}, {B2C_PRIVATE_RECOVERY_PORT:"10000"}, {RENDER_GIT_COMMIT:"b".repeat(40)},
];

test("mail fixture image target pins synthetic identity, exact origin, revision and local DB",()=>{
  assert.equal(mailFixtureTarget(env,revision).origin,origin);
  for(const invalid of denied) assert.throws(()=>mailFixtureTarget({...env,...invalid},revision),/mail_fixture_config_invalid/);
});

async function opening(server) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return server.address().port;
}
async function closing(server) {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
function call(port,path,{method="GET",headers=baseHeaders,body}={}) {
  return new Promise((resolve,reject)=>{
    const req=request({host:"127.0.0.1",port,path,method,headers,agent:false},res=>{
      const chunks=[];
      res.on("data",b=>chunks.push(b));
      res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));
      res.on("error",reject);
    });
    req.on("error",reject);
    req.end(body);
  });
}

test("mail fixture edge only forwards allowlisted routes, sanitized headers and bounded JSON to loopback",async()=>{
  const calls=[];
  const local=createServer(async(req,res)=>{
    const chunks=[];
    for await(const b of req) chunks.push(b);
    calls.push({url:req.url,method:req.method,headers:req.headers,body:Buffer.concat(chunks).toString()});
    if(req.url==="/readyz" && !req.headers.authorization)
      return res.writeHead(401,{"WWW-Authenticate":"Basic realm=fixture","X-B2C-Fixture":"dummy"}).end();
    res.writeHead(200,{"Set-Cookie":"dummy=example; Secure; HttpOnly","Content-Type":"application/json",
      "X-B2C-Revision":revision,"X-Untrusted-Upstream":"drop"}).end("{}");
  });
  const localPort=await opening(local);
  const edge=mailFixtureIngress({...env,PORT:localPort===10000?"10001":"10000",B2C_PRIVATE_RECOVERY_PORT:String(localPort)},revision);
  const port=await opening(edge);
  try {
    const health=await call(port,"/healthz");
    assert.equal(health.status,204);
    assert.equal(health.headers["x-mail-fixture-revision"],revision);
    assert.equal(calls.length,0);
    for(const headers of [
      {...baseHeaders,host:"prod.example.test"},
      {...baseHeaders,"x-forwarded-proto":"http"},
      {...baseHeaders,origin:"https://foreign.example.test"},
      {...baseHeaders,authorization:["Basic one","Basic two"]},
    ]) assert.equal((await call(port,"/readyz",{headers})).status,403);
    assert.equal((await call(port,"/api/b2c/customer-data")).status,404);
    assert.equal((await call(port,"/readyz",{method:"DELETE"})).status,404);
    const oversize="x".repeat(8193);
    assert.equal((await call(port,"/api/b2c/recovery/request",{method:"POST",body:oversize,headers:{
      ...baseHeaders,origin,"content-type":"application/json","content-length":String(oversize.length)}})).status,413);
    assert.equal(calls.length,0);
    const anonymous=await call(port,"/readyz");
    assert.equal(anonymous.status,401);
    assert.equal(anonymous.headers["x-b2c-fixture"],"dummy");
    assert.equal(anonymous.headers["www-authenticate"],"Basic realm=fixture");
    const body=JSON.stringify({email:"approved@example.test"});
    const r=await call(port,"/api/b2c/recovery/request",{method:"POST",body,headers:{
      ...baseHeaders,origin,authorization:"Basic dummy",cookie:"session=dummy",
      "content-type":"application/json","content-length":String(body.length),"x-evil-header":"discard",
    }});
    assert.equal(r.status,200);
    assert.equal(r.headers["cache-control"],"no-store");
    assert.deepEqual(r.headers["set-cookie"],["dummy=example; Secure; HttpOnly"]);
    assert.equal(r.headers["x-untrusted-upstream"],undefined);
    const last=calls.at(-1);
    assert.equal(last.headers.authorization,"Basic dummy");
    assert.equal(last.headers.cookie,"session=dummy");
    assert.equal(last.headers.origin,origin);
    assert.equal(last.headers["x-evil-header"],undefined);
    assert.equal(last.body,body);
    // POST without credentials or body must reach the existing verifier's 401/405 gate.
    const empty=await call(port,"/api/b2c/webhooks/polar",{method:"POST",headers:{...baseHeaders,"content-length":"0"}});
    assert.equal(empty.status,200); // only fake local handler; real verifier returns 401/405.
    assert.equal(calls.at(-1).url,"/api/b2c/webhooks/polar");
  } finally { await closing(edge); await closing(local); }
});

test("mail fixture edge fails closed when private verifier has not started or has disappeared", async()=>{
  const local=createServer();
  const localPort=await opening(local);
  await closing(local);
  const edge=mailFixtureIngress({...env,PORT:localPort===10000?"10001":"10000",B2C_PRIVATE_RECOVERY_PORT:String(localPort)},revision);
  const port=await opening(edge);
  try {
    assert.equal((await call(port,"/readyz")).status,503);
    assert.equal((await call(port,"/healthz")).status,204);
  } finally { await closing(edge); }
});
