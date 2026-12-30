// Preparation-only public loopback OAuth contract. No network, secret storage,
// listener, provider registration, or send is performed by this module.
// The actual issuer and independent revoker must first be reviewed and armed.
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";

const API="https://api.resend.com";
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const MAX_AUTH_MS=300000,ACCESS_MS=900000;
const fail=()=>{throw Error("resend_oauth_preflight_unconfirmed");};
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hash=v=>createHash("sha256").update(v).digest("hex");
const validTime=v=>Number.isSafeInteger(v)&&v>0;
const jwtLike=v=>/^[\w-]+\.[\w-]+\.[\w-]+$/.test(v);
const equal=(a,b)=>typeof a==="string"&&typeof b==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));

function loopback(uri) {
  if(typeof uri!=="string"||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/oauth\/callback$/.test(uri))fail();
  let parsed;try{parsed=new URL(uri);}catch{fail();}
  if(parsed.href!==uri||Number(parsed.port)<1024||Number(parsed.port)>65535)fail();
  return parsed;
}

// Don’t rely on RFC8707 resource or a default scope: Resend ignores resource,
// and omitted scope grants broader permissions. Actual user consent must show
// the exact verified sending domain, separately attested by outside observer.
export function prepareResendOAuth({clientId,redirectUri,runId,deadlineMs,now=Date.now()}){
  const redirect=loopback(redirectUri);
  if(!UUID.test(clientId??"")||!UUID.test(runId??"")||!validTime(now)||!validTime(deadlineMs)||
      deadlineMs<=now||deadlineMs-now>MAX_AUTH_MS)fail();
  const verifier=randomBytes(64).toString("base64url"),state=randomBytes(32).toString("base64url");
  const challenge=createHash("sha256").update(verifier).digest("base64url");
  const url=new URL(API+"/oauth/authorize");
  url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:"code",
    scope:"emails:send",state,code_challenge:challenge,code_challenge_method:"S256"}).toString();
  let spent=false;
  // Returns an opaque form only to the private issuer in memory; no network.
  // A valid callback consumes the single exchange attempt even if transport
  // subsequently fails. Never retry a code or start another grant on ambiguity.
  return Object.freeze({authorizationUrl:url.href,
    consumeCallback(callback,observedAt=Date.now()){
      if(spent||!validTime(observedAt)||observedAt<now||observedAt>=deadlineMs||
          typeof callback!=="string"||callback.length>4096)fail();
      let u;try{u=new URL(callback);}catch{fail();}
      if(u.origin!==redirect.origin||u.pathname!==redirect.pathname||u.username||u.password||u.hash||
          [...u.searchParams.keys()].some(k=>!["code","state"].includes(k))||
          u.searchParams.getAll("code").length!==1||u.searchParams.getAll("state").length!==1||
          !equal(u.searchParams.get("state"),state))fail();
      const code=u.searchParams.get("code");
      if(typeof code!=="string"||!/^[-._~a-zA-Z0-9]{1,2048}$/.test(code))fail();
      spent=true;
      return new URLSearchParams({grant_type:"authorization_code",client_id:clientId,redirect_uri:redirectUri,
        code,code_verifier:verifier});
    }
  });
}

function shapeAccess(value) {
  // JWT shape only. It is NOT cryptographic verification or proof of domain
  // binding: the TLS token exchange and actual consent/readback are required.
  if(typeof value!=="string"||value.length>8192||!jwtLike(value))fail();
  const [header,payload,signature]=value.split(".");
  let h,p;try{h=JSON.parse(Buffer.from(header,"base64url"));p=JSON.parse(Buffer.from(payload,"base64url"));}catch{fail();}
  if(!plain(h)||h.alg!=="ES256"||typeof h.kid!=="string"||!h.kid||
      Buffer.from(signature,"base64url").length!==64||!plain(p)||
      !Number.isSafeInteger(p.iat)||!Number.isSafeInteger(p.exp)||p.exp<=p.iat||
      (p.exp-p.iat)*1000>ACCESS_MS)fail();
  return {issuedAt:p.iat*1000,expiresAt:p.exp*1000};
}

// Input from successful TLS exchange, never log/persist either credential.
// Validate scope and expiration; expose only digests/times to evidence ledger.
// Independent revoker must actually hold refresh token before the fixture
// receives only the access token; this function alone grants no authority.
export function inspectResendOAuthExchange(response,observedAt){
  if(!plain(response)||response.token_type!=="Bearer"||response.scope!=="emails:send"||
      response.expires_in!==900||typeof response.refresh_token!=="string"||
      !/^[!-~]{16,4096}$/.test(response.refresh_token)||jwtLike(response.refresh_token)||response.refresh_token===response.access_token||
      !validTime(observedAt))fail();
  const timing=shapeAccess(response.access_token);
  if(timing.issuedAt>observedAt||timing.expiresAt<=observedAt||observedAt-timing.issuedAt>60000)fail();
  return Object.freeze({...timing,accessSha256:hash(response.access_token),refreshSha256:hash(response.refresh_token)});
}

// Separate independent revoker only. Request is bound to exactly the approved
// client and token digest; a 200 receipt cannot confirm revocation (RFC7009).
// Never refresh/reissue a token as an expiry test or send a mail as a probe.
export function prepareResendOAuthRevoke({clientId,refreshToken,expectedRefreshSha256}){
  if(!UUID.test(clientId??"")||typeof refreshToken!=="string"||
      !/^[!-~]{16,4096}$/.test(refreshToken)||jwtLike(refreshToken)||!SHA.test(expectedRefreshSha256??"")||
      !equal(hash(refreshToken),expectedRefreshSha256))fail();
  return new URLSearchParams({client_id:clientId,token:refreshToken,token_type_hint:"refresh_token"});
}

// Non-secret evidence only. Provider grant list INCLUDES revoked grants; do
// not require absence or accept an arbitrary HTTP401/200 alone. The actual
// observed non-sending error names must be confirmed before accepting them.
// A revoked-at readback plus exact access digest, timing and a denied
// non-sending token probe (distinct from live scoped denial) is mandatory.
export function adjudicateResendOAuthRevocation(input){
  const fields=["grantId","clientId","domainId","consentEvidenceSha256","accessSha256","issuedAt","expiresAt","grantBefore","grantAfter",
    "beforeProbe","afterProbe","revokeRequestedAt","revokeReceiptStatus"];
  if(!exact(input,fields)||!UUID.test(input.grantId??"")||!UUID.test(input.clientId??"")||
      !UUID.test(input.domainId??"")||!SHA.test(input.consentEvidenceSha256??"")||
      !SHA.test(input.accessSha256??"")||!validTime(input.issuedAt)||!validTime(input.expiresAt)||
      input.expiresAt<=input.issuedAt||input.expiresAt-input.issuedAt>ACCESS_MS||
      !validTime(input.revokeRequestedAt)||input.revokeReceiptStatus!==200)fail();
  const b=input.grantBefore,a=input.grantAfter;
  const validGrant=g=>exact(g,["id","clientId","scopes","domainId","createdAt","revokedAt","observedAt","evidenceSha256"])&&
    g.id===input.grantId&&g.clientId===input.clientId&&Array.isArray(g.scopes)&&
    g.scopes.length===1&&g.scopes[0]==="emails:send"&&g.domainId===input.domainId&&validTime(g.createdAt)&&
    validTime(g.observedAt)&&SHA.test(g.evidenceSha256??"");
  if(!validGrant(b)||!validGrant(a)||b.domainId!==a.domainId||b.createdAt!==a.createdAt||
      b.revokedAt!==null||!validTime(a.revokedAt)||b.createdAt>input.issuedAt||
      b.observedAt<input.issuedAt||b.observedAt>input.revokeRequestedAt||
      a.revokedAt<input.revokeRequestedAt||a.observedAt<a.revokedAt)fail();
  const p=input.beforeProbe,q=input.afterProbe;
  const validProbe=v=>exact(v,["method","endpoint","accessSha256","status","error","observedAt","evidenceSha256"])&&
    v.method==="GET"&&v.endpoint==="/domains"&&v.accessSha256===input.accessSha256&&
    validTime(v.observedAt)&&SHA.test(v.evidenceSha256??"");
  if(!validProbe(p)||!validProbe(q)||p.observedAt<input.issuedAt||p.observedAt>input.revokeRequestedAt||
      q.observedAt<a.revokedAt||q.observedAt> a.observedAt||
      q.observedAt>=input.expiresAt||input.revokeRequestedAt>=input.expiresAt)fail();
  // Documented error names for non-sending endpoints, not generic statuses.
  // If the live provider uses another OAuth shape, this remains unconfirmed;
  // do not silently broaden it or treat post-expiry denial as revocation.
  const scopedDenial=(p.status===403&&p.error==="invalid_permission")||
    (p.status===401&&p.error==="restricted_api_key");
  const revokedDenial=q.status===401&&q.error==="invalid_token";
  if(!scopedDenial||!revokedDenial)fail();
  return Object.freeze({grantId:input.grantId,revocationEvidenceConsistent:true,finalProof:false});
}
