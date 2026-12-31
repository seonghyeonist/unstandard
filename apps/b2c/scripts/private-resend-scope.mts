import {assertPrivateOAuthEnvironment, privateOAuthHandoff} from "./private-resend-oauth.mts";
// Private real-mail rehearsal only. The observer verifies provider scope and
// issuance outside the fixture; a confirmation string alone is not evidence.
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const forbidden=/^(?:B2C_(?:LIVE_|POLAR_|CLOUDFLARED$|PINGGY_FREE$|LOCALHOST_RUN$|LOCAL_MAIL_SINK$|PRIVATE_MAIL_LEDGER$)|CI$|GITHUB_ACTIONS$)/;

// Keep the private sender and the IDs-only observer on the same recipient
// contract. Only the independently reserved ledger binds the exact mailbox.
export function privateGmailInbox(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 &&
    /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@gmail\.com$/i.test(value);
}

export function privateResendScope(env: NodeJS.ProcessEnv) {
  const runId=env.B2C_PRIVATE_MAIL_RUN_ID ?? "";
  const host="unstandard-rehearsal-"+runId.replaceAll("-","")+".onrender.com";
  const origin="https://"+host;
  const oauth=env.B2C_PRIVATE_RESEND_KEY_SCOPE === "verified-domain-oauth-emails-send";
  assertPrivateOAuthEnvironment(env,oauth);
  if(!privateGmailInbox(env.B2C_TEST_INBOX) || env.RENDER !== "true" || !/^srv-[a-z0-9]+$/.test(env.RENDER_SERVICE_ID ?? "") ||
      env.RENDER_SERVICE_ID !== env.B2C_PRIVATE_EXPECT_SERVICE_ID ||
      !uuid.test(runId) || env.B2C_ORIGIN !== origin || env.RENDER_EXTERNAL_URL !== origin ||
      env.RENDER_EXTERNAL_HOSTNAME !== host ||
      env.B2C_TEST_MAIL_FROM !== "rehearsal@unstandard.app" ||
      (!oauth && env.B2C_PRIVATE_RESEND_KEY_SCOPE !== "verified-domain-sending-access") ||
      !uuid.test(env.B2C_PRIVATE_RESEND_DOMAIN_ID ?? "") ||
      (!oauth && !/^re_[a-zA-Z0-9_-]{8,256}$/.test(env.B2C_TEST_RESEND_KEY ?? "")) ||
      env.B2C_PRIVATE_SHELL_CONFIRM !== "owner-approved-provider-shell-dummy-verified" ||
      !sha.test(env.B2C_PRIVATE_OBSERVER_RECEIPT_SHA256 ?? "") ||
      !env.B2C_MAIL_CONTROL_URL || !env.B2C_MAIL_CONTROL_HOST ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || Object.keys(env).some(name=>forbidden.test(name))) {
    throw Error("private_resend_scope_invalid");
  }
  const assertSendAllowed=oauth?privateOAuthHandoff(env,{runId,origin,serviceId:env.RENDER_SERVICE_ID!,
    domainId:env.B2C_PRIVATE_RESEND_DOMAIN_ID!,revision:env.GITHUB_SHA??"",inbox:env.B2C_TEST_INBOX!,sender:env.B2C_TEST_MAIL_FROM!,observerReceiptSha:env.B2C_PRIVATE_OBSERVER_RECEIPT_SHA256!}):undefined;
  return {runId,origin,...(assertSendAllowed?{assertSendAllowed}:{})};
}
