import assert from "node:assert/strict";
import test from "node:test";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {privateOAuthHandoff} from "../scripts/private-resend-oauth.mts";
import {privateResendScope} from "../scripts/private-resend-scope.mts";
const now=Math.floor(Date.now()/1000)*1000;
const runId="11111111-1111-4111-8111-111111111111",domainId="22222222-2222-4222-8222-222222222222",
 clientId="33333333-3333-4333-8333-333333333333",grantId="44444444-4444-4444-8444-444444444444";
const host="unstandard-rehearsal-"+runId.replaceAll("-","")+".onrender.com",origin="https://"+host;
const serviceId="srv-"+"a".repeat(20),revision="b".repeat(40),inbox="synthetic+recovery@gmail.com",sender="rehearsal@unstandard.app";
const observerReceiptSha="f".repeat(64);
const scope={runId,origin,serviceId,domainId,revision,inbox,sender,observerReceiptSha};
const digest=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
function canonical(v:any):string{
  if(v===null||typeof v!=="object")return JSON.stringify(v);
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
}
const enc=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt=enc({alg:"ES256",kid:"fake"})+"."+enc({iat:now/1000-5,exp:now/1000+895})+"."+Buffer.alloc(64).toString("base64url");
const scheduler=generateKeyPairSync("ed25519"), revoker=generateKeyPairSync("ed25519");
const spki=(p:typeof scheduler.publicKey)=>p.export({format:"der",type:"spki"});
const schedulerPin=digest(spki(scheduler.publicKey)),revokerPin=digest(spki(revoker.publicKey));
const arm={version:1,scopeSha:digest(canonical(scope)),runId,clientId,domainId,schedulerId:"outside-scheduler-001",
 revokerId:"outside-revoker-001",revokerPin,armedAt:now-60000,revokeAt:now+600000,scheduleSha:"c".repeat(64)};
const hold={version:1,scopeSha:arm.scopeSha,armSha:digest(canonical(arm)),runId,clientId,grantId,domainId,
 revokerId:arm.revokerId,accessSha:digest(jwt),refreshSha:digest("synthetic-refresh-never-in-fixture"),consentSha:"d".repeat(64),
 durableReceiptSha:"e".repeat(64),issuedAt:now-5000,expiresAt:now+895000,heldAt:now-3000};
const envelope=(payload:object,key:typeof scheduler.privateKey,purpose:string)=>enc({payload,signature:sign(null,Buffer.from(purpose+"\n"+canonical(payload)),key).toString("base64url")});
function configuration(a:object=arm,b:object=hold):NodeJS.ProcessEnv{return {
 B2C_TEST_INBOX:inbox,RENDER:"true",RENDER_SERVICE_ID:serviceId,B2C_PRIVATE_EXPECT_SERVICE_ID:serviceId,
 B2C_PRIVATE_MAIL_RUN_ID:runId,B2C_ORIGIN:origin,RENDER_EXTERNAL_URL:origin,RENDER_EXTERNAL_HOSTNAME:host,
 B2C_TEST_MAIL_FROM:sender,GITHUB_SHA:revision,B2C_TEST_RESEND_KEY:jwt,
 B2C_PRIVATE_RESEND_KEY_SCOPE:"verified-domain-oauth-emails-send",B2C_PRIVATE_RESEND_DOMAIN_ID:domainId,
 B2C_PRIVATE_SHELL_CONFIRM:"owner-approved-provider-shell-dummy-verified",B2C_PRIVATE_OBSERVER_RECEIPT_SHA256:observerReceiptSha,
 B2C_MAIL_CONTROL_URL:"postgresql://synthetic_mail:dummy@dummy.invalid:5432/unstandard_control",B2C_MAIL_CONTROL_HOST:"dummy.invalid",
 B2C_PRIVATE_RESEND_OAUTH_ARM:envelope(a,scheduler.privateKey,"unstandard-resend-revocation-arm-v1"),
 B2C_PRIVATE_RESEND_OAUTH_HOLD:envelope(b,revoker.privateKey,"unstandard-resend-refresh-held-v1"),
 B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PUB:spki(scheduler.publicKey).toString("base64url"),
 B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PIN:schedulerPin,
 B2C_PRIVATE_RESEND_OAUTH_REVOKER_PUB:spki(revoker.publicKey).toString("base64url"),
 B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN:revokerPin,
};}
test("legitimate independently signed synthetic arm + held receipt enters private fixture, only access present",()=>{
 const e=configuration(),v=privateResendScope(e);assert.equal(v.runId,runId);assert.equal(v.origin,origin);
 assert.equal(typeof v.assertSendAllowed,"function");v.assertSendAllowed!();
 assert.ok(!JSON.stringify(v).includes(jwt));assert.ok(!JSON.stringify(e).includes("synthetic-refresh-never-in-fixture"));
});
test("OAuth scope alone is not authority: bad/missing receipt, static mode, refresh or CI denied",()=>{
 const e=configuration();
 for(const patch of [{B2C_PRIVATE_RESEND_OAUTH_ARM:""},{B2C_PRIVATE_RESEND_OAUTH_HOLD:""},{B2C_PRIVATE_RESEND_OAUTH_HOLD:e.B2C_PRIVATE_RESEND_OAUTH_ARM},
 {B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN:schedulerPin},{B2C_PRIVATE_RESEND_KEY_SCOPE:"verified-domain-sending-access",B2C_TEST_RESEND_KEY:"re_DUMMY_SCOPE_ONLY"},
 {B2C_PRIVATE_RESEND_REFRESH_TOKEN:"synthetic"},{B2C_PRIVATE_RESEND_OAUTH_REFRESH_TOKEN:"synthetic"},{CI:""},{GITHUB_ACTIONS:"false"},
 {B2C_PRIVATE_OBSERVER_RECEIPT_SHA256:"0".repeat(64)},{B2C_TEST_INBOX:"foreign@gmail.com"},{B2C_PRIVATE_RESEND_DOMAIN_ID:grantId},{GITHUB_SHA:"d".repeat(40)},
 {B2C_TEST_RESEND_KEY:jwt.replace("fake","not-a-real-token")+"a"}])
 assert.throws(()=>privateResendScope({...e,...patch}),/private_resend_(?:oauth_handoff|scope)_invalid/);
});
test("independently signed but wrong run, access, consent, arm or hold timing is rejected",()=>{
 for(const changes of [{runId:grantId},{domainId:grantId},{clientId:grantId},{accessSha:"0".repeat(64)},{refreshSha:hold.accessSha},
  {consentSha:""},{durableReceiptSha:""},{heldAt:now+1},{issuedAt:now},{expiresAt:now+896000},{armSha:"0".repeat(64)}]){
  assert.throws(()=>privateOAuthHandoff(configuration(arm,{...hold,...changes}),scope,()=>now),/handoff_invalid/);
 }
 for(const changes of [{armedAt:now},{armedAt:now-400000},{revokeAt:now+900000},{revokeAt:now+10000},
  {revokerId:arm.schedulerId},{revokerPin:schedulerPin},{scopeSha:"0".repeat(64)}]){
  const a={...arm,...changes};
  assert.throws(()=>privateOAuthHandoff(configuration(a,{...hold,armSha:digest(canonical(a))}),scope,()=>now),/handoff_invalid/);
 }
});
test("rechecking after asynchronous admission refuses time rollback or scheduled-revoke boundary",()=>{
 let tick=now;
 const guard=privateOAuthHandoff(configuration(),scope,()=>tick);
 tick=now+1;guard();tick=now;assert.throws(guard,/handoff_invalid/);
 tick=arm.revokeAt-10000;assert.throws(guard,/handoff_invalid/);
 assert.throws(()=>privateOAuthHandoff(configuration(),scope,()=>now+301000),/handoff_invalid/);
});
