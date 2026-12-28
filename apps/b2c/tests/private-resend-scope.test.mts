import assert from "node:assert/strict";
import test from "node:test";
import {privateResendScope} from "../scripts/private-resend-scope.mts";

const runId="11111111-1111-4111-8111-111111111111";
const host="unstandard-rehearsal-"+runId.replaceAll("-","")+".onrender.com", origin="https://"+host;
const env={
  B2C_TEST_INBOX:"approved.synthetic+test@gmail.com",RENDER:"true",RENDER_SERVICE_ID:"srv-dummy",B2C_PRIVATE_EXPECT_SERVICE_ID:"srv-dummy",
  B2C_PRIVATE_MAIL_RUN_ID:runId,B2C_ORIGIN:origin,RENDER_EXTERNAL_URL:origin,RENDER_EXTERNAL_HOSTNAME:host,
  B2C_TEST_MAIL_FROM:"rehearsal@unstandard.app",B2C_TEST_RESEND_KEY:"re_DUMMY_SCOPE_ONLY",
  B2C_PRIVATE_RESEND_KEY_SCOPE:"verified-domain-sending-access",
  B2C_PRIVATE_RESEND_DOMAIN_ID:"22222222-2222-4222-8222-222222222222",
  B2C_PRIVATE_SHELL_CONFIRM:"owner-approved-provider-shell-dummy-verified",
  B2C_PRIVATE_OBSERVER_RECEIPT_SHA256:"a".repeat(64),
  B2C_MAIL_CONTROL_URL:"postgresql://synthetic_mail:dummy@dummy.invalid:5432/unstandard_control",
  B2C_MAIL_CONTROL_HOST:"dummy.invalid",
};

test("real private mail scope permits only the dedicated reviewed synthetic sender, provider and ledger",()=>{
  assert.deepEqual(privateResendScope(env), {runId,origin});
  for(const invalid of [
    {B2C_TEST_MAIL_FROM:"onboarding@resend.dev"}, {B2C_TEST_MAIL_FROM:"support@unstandard.app"},
    {B2C_TEST_MAIL_FROM:"rehearsal@other.example.test"}, {B2C_PRIVATE_RESEND_KEY_SCOPE:"all-domains"},
    {B2C_PRIVATE_RESEND_DOMAIN_ID:""}, {B2C_TEST_RESEND_KEY:"oauth-token-not-supported"},
    {B2C_PRIVATE_SHELL_CONFIRM:""}, {B2C_PRIVATE_OBSERVER_RECEIPT_SHA256:""},
    {B2C_MAIL_CONTROL_URL:""}, {B2C_MAIL_CONTROL_HOST:""}, {B2C_PRIVATE_MAIL_LEDGER:"/tmp/dummy"},
    {RENDER_SERVICE_ID:"srv-other"}, {RENDER_EXTERNAL_HOSTNAME:"wrong.example.test"},
    {B2C_ORIGIN:"https://unstandard.app"}, {B2C_PRIVATE_MAIL_RUN_ID:"invalid"},
    {NODE_TLS_REJECT_UNAUTHORIZED:"0"}, {CI:""}, {GITHUB_ACTIONS:"false"},
    {B2C_LIVE_RESEND_KEY:"dummy"}, {B2C_POLAR_ACCESS_TOKEN:"dummy"}, {B2C_CLOUDFLARED:"dummy"},
  ]) assert.throws(()=>privateResendScope({...env,...invalid}),/private_resend_scope_invalid/);
});

test("fixture refuses inboxes that the Gmail-only observer cannot correlate",()=>{
  for(const inbox of ["","approved@example.test","a..b@gmail.com","x".repeat(246)+"@gmail.com"])
    assert.throws(()=>privateResendScope({...env,B2C_TEST_INBOX:inbox}),/private_resend_scope_invalid/);
});
