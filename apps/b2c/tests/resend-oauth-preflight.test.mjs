import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {prepareResendOAuth,inspectResendOAuthExchange,prepareResendOAuthRevoke,adjudicateResendOAuthRevocation} from "../ops/recovery/resend-oauth-preflight.mjs";

const now=Date.parse("2026-12-31T00:00:00Z"),clientId="11111111-1111-4111-8111-111111111111",
  runId="22222222-2222-4222-8222-222222222222",domainId="33333333-3333-4333-8333-333333333333",
  grantId="44444444-4444-4444-8444-444444444444",redirectUri="http://127.0.0.1:49152/oauth/callback";
const args={clientId,runId,redirectUri,now,deadlineMs:now+300000};
const digest=s=>createHash("sha256").update(s).digest("hex");
test("single-use loopback PKCE, exact sending scope, no resource/default full_access",()=>{
  const a=prepareResendOAuth(args),url=new URL(a.authorizationUrl);
  assert.equal(url.origin,"https://api.resend.com");assert.equal(url.pathname,"/oauth/authorize");
  assert.equal(url.searchParams.get("scope"),"emails:send");
  assert.equal(url.searchParams.has("resource"),false);
  assert.equal(url.searchParams.get("code_challenge_method"),"S256");
  const callback=redirectUri+"?code=SYNTHETIC_CODE&state="+url.searchParams.get("state");
  const body=a.consumeCallback(callback,now+1);
  assert.equal(body.get("client_id"),clientId);
  assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"),url.searchParams.get("code_challenge"));
  assert.throws(()=>a.consumeCallback(callback,now+2),/preflight_unconfirmed/);
});
test("bad redirect, state substitution, duplicate callback, error, expiry, and foreign scheme are refused",()=>{
  for(const patch of [{redirectUri:"https://localhost:49152/oauth/callback"},{redirectUri:"http://127.0.0.1:1/oauth/callback"},
    {redirectUri:redirectUri+"?x=1"},{clientId:"https://example.invalid/client.json"},{deadlineMs:now+300001}])
    assert.throws(()=>prepareResendOAuth({...args,...patch}),/preflight_unconfirmed/);
  const a=prepareResendOAuth(args),state=new URL(a.authorizationUrl).searchParams.get("state");
  for(const u of [redirectUri+"?code=x&state=wrong",redirectUri+"?code=x&code=y&state="+state,
    redirectUri+"?code=x&state="+state+"&state="+state,redirectUri+"?error=access_denied&state="+state,
    redirectUri+"?code=x&state="+state+"#fragment","http://127.0.0.1:49153/oauth/callback?code=x&state="+state])
    assert.throws(()=>a.consumeCallback(u,now+1),/preflight_unconfirmed/);
  assert.throws(()=>a.consumeCallback(redirectUri+"?code=x&state="+state,now+300000),/preflight_unconfirmed/);
});
const encode=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt=(alg="ES256",exp=now/1000+900)=>encode({alg,kid:"synthetic"})+"."+encode({iat:now/1000,exp})+"."+Buffer.alloc(64).toString("base64url");
const response={access_token:jwt(),refresh_token:"SYNTHETIC_REFRESH_ONLY_123456789",token_type:"Bearer",expires_in:900,scope:"emails:send"};
test("token exchange preparation returns digests only and rejects broader scope/invalid timing",()=>{
  const a=inspectResendOAuthExchange(response,now+1);
  assert.equal(a.accessSha256,digest(response.access_token));
  assert.equal(a.refreshSha256,digest(response.refresh_token));
  assert.ok(!JSON.stringify(a).includes(response.refresh_token));
  for(const patch of [{scope:"full_access"},{scope:"emails:send full_access"},{expires_in:901},
    {token_type:"Basic"},{access_token:jwt("none")},{access_token:jwt("ES256",now/1000+901)},
    {refresh_token:response.access_token},{refresh_token:""}])
    assert.throws(()=>inspectResendOAuthExchange({...response,...patch},now+1),/preflight_unconfirmed/);
  assert.throws(()=>inspectResendOAuthExchange(response,now+900000),/preflight_unconfirmed/);
});
test("revoker form can target exactly independently reserved refresh token, not access token or another grant",()=>{
  const expectedRefreshSha256=digest(response.refresh_token);
  const form=prepareResendOAuthRevoke({clientId,refreshToken:response.refresh_token,expectedRefreshSha256});
  assert.equal(form.get("client_id"),clientId);
  assert.equal(form.get("token_type_hint"),"refresh_token");
  assert.equal(form.get("token"),response.refresh_token);
  assert.throws(()=>prepareResendOAuthRevoke({clientId,refreshToken:response.access_token,expectedRefreshSha256}),/preflight_unconfirmed/);
});
function evidence(){
  const accessSha256=digest(response.access_token);
  const g={id:grantId,clientId,scopes:["emails:send"],domainId,createdAt:now-1000,evidenceSha256:"a".repeat(64)};
  const p={method:"GET",endpoint:"/domains",accessSha256,evidenceSha256:"b".repeat(64)};
  return {grantId,clientId,domainId,consentEvidenceSha256:"c".repeat(64),accessSha256,issuedAt:now,expiresAt:now+900000,
    grantBefore:{...g,revokedAt:null,observedAt:now+1000},grantAfter:{...g,revokedAt:now+3000,observedAt:now+6000},
    beforeProbe:{...p,status:403,error:"invalid_permission",observedAt:now+1500},
    afterProbe:{...p,status:401,error:"invalid_token",observedAt:now+5000},
    revokeRequestedAt:now+2000,revokeReceiptStatus:200};
}
test("a revoked grant remains visible with revoked_at, exact before/after denial must change before expiry",()=>{
  const r=adjudicateResendOAuthRevocation(evidence());
  assert.deepEqual(r,{grantId,revocationEvidenceConsistent:true,finalProof:false});
  for(const change of [
    e=>e.grantAfter.revokedAt=null,e=>e.grantAfter.id=domainId,e=>e.grantAfter.domainId=clientId,
    e=>e.grantBefore.scopes.push("full_access"),e=>e.afterProbe.status=403,e=>e.afterProbe.error="restricted_api_key",
    e=>e.afterProbe.accessSha256="d".repeat(64),e=>e.afterProbe.observedAt=e.expiresAt,
    e=>e.afterProbe.endpoint="/emails",e=>e.beforeProbe.error="invalid_token",
    e=>e.consentEvidenceSha256="",e=>e.revokeReceiptStatus=204]){
    const e=evidence();change(e);
    assert.throws(()=>adjudicateResendOAuthRevocation(e),/preflight_unconfirmed/);
  }
});
