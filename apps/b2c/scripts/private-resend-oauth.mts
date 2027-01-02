// Private rehearsal OAuth handoff only. No token issuance, refresh, network or
// authorization is implied by a receipt. Independent scheduler and revoker
// must be operated outside Render; their public trust pins are provisioned
// separately from the access token. Never pass the refresh token to the fixture.
import {createHash, createPublicKey, timingSafeEqual, verify} from "node:crypto";

const sha=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const actor=/^outside-[a-z0-9-]{8,64}$/;
const fail=(): never => {throw Error("private_resend_oauth_handoff_invalid");};
const digest=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
const timestamp=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>record(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function canonical(v:unknown):string {
  if(v===null||typeof v==="string"||typeof v==="boolean"||Number.isSafeInteger(v))return JSON.stringify(v);
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  if(record(v))return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
  return fail();
}
function decoded(v:string|undefined,max:number) {
  if(!v||v.length>max||!/^[A-Za-z0-9_-]+$/.test(v))return fail();
  const bytes=Buffer.from(v,"base64url");
  if(bytes.toString("base64url")!==v)return fail();
  return bytes;
}
function trustedPublicKey(encoded:string|undefined,pin:string|undefined){
  if(!pin||!sha.test(pin))return fail();
  try{
    const bytes=decoded(encoded,4096);
    const key=createPublicKey({key:bytes,format:"der",type:"spki"});
    if(key.asymmetricKeyType!=="ed25519"||digest(key.export({format:"der",type:"spki"}))!==pin)return fail();
    return key;
  }catch{return fail();}
}
function envelope(encoded:string|undefined,key:ReturnType<typeof trustedPublicKey>,purpose:string){
  try{
    const e:unknown=JSON.parse(decoded(encoded,16384).toString("utf8"));
    if(!exact(e,["payload","signature"])||!record(e.payload)||typeof e.signature!=="string")return fail();
    const signature=decoded(e.signature,128);
    if(signature.length!==64||!verify(null,Buffer.from(purpose+"\n"+canonical(e.payload)),key,signature))return fail();
    return e.payload;
  }catch{return fail();}
}
function accessTiming(value:string){
  if(value.length>8192||!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value))return fail();
  try{
    const [h,p,s]=value.split(".");
    const header:unknown=JSON.parse(decoded(h,4096).toString("utf8"));
    const payload:unknown=JSON.parse(decoded(p,8192).toString("utf8"));
    if(!record(header)||header.alg!=="ES256"||typeof header.kid!=="string"||!header.kid||
      decoded(s,128).length!==64||!record(payload)||!timestamp(payload.iat)||!timestamp(payload.exp)||
      payload.exp<=payload.iat||payload.exp-payload.iat>900)return fail();
    return {issuedAt:payload.iat*1000,expiresAt:payload.exp*1000};
  }catch{return fail();}
}
const oauthFields=["B2C_PRIVATE_RESEND_OAUTH_ARM","B2C_PRIVATE_RESEND_OAUTH_HOLD",
 "B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PUB","B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PIN",
 "B2C_PRIVATE_RESEND_OAUTH_REVOKER_PUB","B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN"];
export function assertPrivateOAuthEnvironment(env:NodeJS.ProcessEnv,oauth:boolean){
  // No refresh credential, client secret or extraneous OAuth configuration.
  if(Object.keys(env).some(k=>/^B2C_.*(?:REFRESH_TOKEN|CLIENT_SECRET)/i.test(k)||
    (k.startsWith("B2C_PRIVATE_RESEND_OAUTH_")&&(!oauth||!oauthFields.includes(k)))))return fail();
}
type Scope={runId:string;origin:string;serviceId:string;domainId:string;revision:string;inbox:string;sender:string;observerReceiptSha:string};
export function privateOAuthHandoff(env:NodeJS.ProcessEnv,scope:Scope,clock=Date.now){
  assertPrivateOAuthEnvironment(env,true);
  const token=env.B2C_TEST_RESEND_KEY;
  if(!token||!uuid.test(scope.runId)||!uuid.test(scope.domainId)||!/^srv-[a-z0-9]{20}$/.test(scope.serviceId)||
    !/^[a-f0-9]{40}$/.test(scope.revision)||!sha.test(scope.observerReceiptSha))return fail();
  const now=clock();
  const {issuedAt,expiresAt}=accessTiming(token);
  const tokenSha=digest(token);
  const scopeSha=digest(canonical(scope));
  const scheduler=trustedPublicKey(env.B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PUB,env.B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PIN);
  const revoker=trustedPublicKey(env.B2C_PRIVATE_RESEND_OAUTH_REVOKER_PUB,env.B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN);
  if(env.B2C_PRIVATE_RESEND_OAUTH_SCHEDULER_PIN===env.B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN)return fail();
  const a=envelope(env.B2C_PRIVATE_RESEND_OAUTH_ARM,scheduler,"unstandard-resend-revocation-arm-v1");
  const b=envelope(env.B2C_PRIVATE_RESEND_OAUTH_HOLD,revoker,"unstandard-resend-refresh-held-v1");
  if(!exact(a,["version","scopeSha","runId","clientId","domainId","schedulerId","revokerId","revokerPin",
    "armedAt","revokeAt","scheduleSha"])||a.version!==1||a.scopeSha!==scopeSha||a.runId!==scope.runId||
    a.domainId!==scope.domainId||typeof a.clientId!=="string"||!uuid.test(a.clientId)||
    typeof a.schedulerId!=="string"||!actor.test(a.schedulerId)||typeof a.revokerId!=="string"||!actor.test(a.revokerId)||
    a.schedulerId===a.revokerId||a.revokerPin!==env.B2C_PRIVATE_RESEND_OAUTH_REVOKER_PIN||
    typeof a.scheduleSha!=="string"||!sha.test(a.scheduleSha)||!timestamp(a.armedAt)||!timestamp(a.revokeAt)||
    a.armedAt>=issuedAt||issuedAt-a.armedAt>300000||a.revokeAt>=expiresAt-30000||a.revokeAt<=issuedAt)return fail();
  if(!exact(b,["version","scopeSha","armSha","runId","clientId","grantId","domainId","revokerId","accessSha",
    "refreshSha","consentSha","durableReceiptSha","issuedAt","expiresAt","heldAt"])||
    b.version!==1||b.scopeSha!==scopeSha||b.armSha!==digest(canonical(a))||b.runId!==scope.runId||
    b.clientId!==a.clientId||typeof b.grantId!=="string"||!uuid.test(b.grantId)||b.domainId!==scope.domainId||
    b.revokerId!==a.revokerId||typeof b.accessSha!=="string"||!sha.test(b.accessSha)||
    !timingSafeEqual(Buffer.from(b.accessSha),Buffer.from(tokenSha))||
    typeof b.refreshSha!=="string"||!sha.test(b.refreshSha)||b.refreshSha===tokenSha||
    typeof b.consentSha!=="string"||!sha.test(b.consentSha)||typeof b.durableReceiptSha!=="string"||!sha.test(b.durableReceiptSha)||
    b.issuedAt!==issuedAt||b.expiresAt!==expiresAt||!timestamp(b.heldAt)||b.heldAt<issuedAt||b.heldAt>now||
    now-b.heldAt>300000||!timestamp(now)||now<issuedAt||a.revokeAt-now<15000)return fail();
  const revokeAt=a.revokeAt;
  let previous=now;
  // Call again AFTER the durable one-send admission and just BEFORE fetch. A
  // revoked/expired credential must not attempt a provider send; no retry.
  return ()=>{const t=clock();if(!timestamp(t)||t<previous||t>=revokeAt-10000||t>=expiresAt-10000)fail();previous=t;};
}
