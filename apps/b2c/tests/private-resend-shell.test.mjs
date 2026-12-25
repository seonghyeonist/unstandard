import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";

const wrapper = fileURLToPath(new URL("../ops/rehearsal/private-resend-shell.sh", import.meta.url));
const run = "11111111-1111-4111-8111-111111111111";
const origin = "https://unstandard-rehearsal-" + run.replaceAll("-", "") + ".onrender.com";
const fakeKey = "re_DUMMY_SECRET_123";
const fakeReceipt = origin + "/recover?lang=ko#token=DUMMY_RECEIPT_123";
const keyPrompt = "Paste the temporary Resend Sending Access key";
const receiptPrompt = "paste its complete recovery URL";
const fakeNode = `#!/usr/bin/env bash
set -eu
[[ ! -t 0 && "$B2C_TEST_RESEND_KEY" == re_DUMMY_SECRET_123 && "$B2C_TEST_MAIL_FROM" == rehearsal@unstandard.app ]] || exit 81
printf '%s\\n' "SHOULD_NOT_LOG_$B2C_TEST_RESEND_KEY" >&2
printf '%s\\n' "SHOULD_NOT_LOG_$B2C_TEST_RESEND_KEY"
if [[ \${SIMULATE_FAIL:-} == 1 ]]; then exit 82; fi
printf '%s\\n' '{"revision":"'$GITHUB_SHA'","resendAccepted":1,"waitingForPrivateInboxReceipt":true}'
IFS= read -r receipt || exit 83
[[ "$receipt" == "$B2C_ORIGIN/recover?lang=ko#token=DUMMY_RECEIPT_123" ]] || exit 84
printf '%s\\n' "SHOULD_NOT_LOG_$receipt"
printf '%s\\n' '{"revision":"'$GITHUB_SHA'","transport":"resend","resendAccepted":1,"privateReceiptClaimVerified":true,"simultaneousClaims":[200,404],"replay":404,"sameCard":true,"expiry":"separate-mock-fixture"}'
printf '%s\\n' '{"revision":"'$GITHUB_SHA'","privateLoopbackClosed":true,"providerTeardownRequired":true}'
`;

async function terminal(overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "b2c-private-shell-"));
  try {
    mkdirSync(join(cwd, "bin"));
    mkdirSync(join(cwd, "scripts"));
    writeFileSync(join(cwd, "scripts/verify-protected-https.mts"), "// dummy; never evaluated\n", {mode: 0o600});
    writeFileSync(join(cwd, "bin/node"), fakeNode, {mode: 0o700});
    const env = {
      PATH: join(cwd, "bin") + ":/usr/bin:/bin",
      RENDER: "true", RENDER_SERVICE_ID: "srv-abc",
      B2C_PRIVATE_EXPECT_SERVICE_ID: "srv-abc",
      B2C_MAIL_CONTROL_URL: "postgres://dummy.invalid",
      B2C_MAIL_CONTROL_HOST: "dummy.invalid",
      B2C_PRIVATE_MAIL_LEDGER_CONFIRM: "same-private-durable-run-ledger",
      B2C_PRIVATE_SHELL_CONFIRM: "owner-approved-provider-shell-dummy-verified",
      B2C_PRIVATE_OBSERVER_RECEIPT_SHA256: "b".repeat(64),
      B2C_PRIVATE_RECOVERY_CONFIRM: "single-recovery-email-to-approved-inbox",
      B2C_PAYMENT_MODE: "sandbox", B2C_TEST_MAIL_FROM: "rehearsal@unstandard.app",
      B2C_PRIVATE_RESEND_KEY_SCOPE: "verified-domain-sending-access",
      B2C_PRIVATE_RESEND_DOMAIN_ID: "22222222-2222-4222-8222-222222222222",
      B2C_TEST_INBOX: "approved@example.test", GITHUB_SHA: "a".repeat(40),
      B2C_PRIVATE_MAIL_RUN_ID: run, B2C_ORIGIN: origin, RENDER_EXTERNAL_URL: origin,
      RENDER_EXTERNAL_HOSTNAME: new URL(origin).hostname,
      ...overrides,
    };
    const quote = "'" + wrapper.replaceAll("'", "'\\''") + "'";
    const child = spawn("/usr/bin/script", ["-qefc", "bash " + quote, "/dev/null"],
      {cwd, env, stdio: ["pipe", "pipe", "pipe"]});
    return await new Promise((resolve, reject) => {
      let output = "";
      let keySent = false;
      let receiptSent = false;
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("dummy_shell_timeout")); }, 15000);
      child.stdin.on("error", () => {});
      function receive(chunk) {
        output += String(chunk);
        if (!keySent && output.includes(keyPrompt)) {
          keySent = true;
          child.stdin.write(fakeKey + "\n");
        }
        if (!receiptSent && output.includes(receiptPrompt)) {
          receiptSent = true;
          child.stdin.write(fakeReceipt + "\n");
        }
      }
      child.stdout.on("data", receive);
      child.stderr.on("data", receive);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => {
        clearTimeout(timer);
        child.stdin.destroy();
        resolve({code, output, keySent, receiptSent});
      });
    });
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
}

test("private provider Shell uses hidden input and accepts only the fake child's expected receipt sequence", {skip: process.platform !== "linux"}, async () => {
  const r = await terminal();
  assert.equal(r.code, 0);
  assert.ok(r.keySent && r.receiptSent);
  assert.ok(r.output.includes("Actual receipt and same-card recovery verified"));
  assert.ok(!r.output.includes(fakeKey), "dummy key was not echoed");
  assert.ok(!r.output.includes(fakeReceipt), "dummy receipt was not echoed");
  assert.ok(!r.output.includes("SHOULD_NOT_LOG_"), "unrecognized child output was suppressed");
});

test("private provider Shell fails before any key prompt without exact independent gates", {skip: process.platform !== "linux"}, async () => {
  for (const override of [
    {CI: "true"}, {RENDER_EXTERNAL_URL: "https://wrong.example.test"},
    {B2C_PRIVATE_SHELL_CONFIRM: ""}, {B2C_PRIVATE_OBSERVER_RECEIPT_SHA256: ""},
    {B2C_PRIVATE_MAIL_LEDGER: "/tmp/forbidden"}, {RENDER_SERVICE_ID: "srv-other"},
    {B2C_POLAR_ACCESS_TOKEN: "dummy-forbidden"}, {B2C_MAIL_CONTROL_URL: ""},
    {B2C_TEST_MAIL_FROM: "onboarding@resend.dev"}, {B2C_TEST_MAIL_FROM: "support@unstandard.app"},
    {B2C_PRIVATE_RESEND_KEY_SCOPE: ""}, {B2C_PRIVATE_RESEND_DOMAIN_ID: "invalid"},
    {NODE_TLS_REJECT_UNAUTHORIZED: "0"}, {RENDER_EXTERNAL_HOSTNAME: "wrong.example.test"},
  ]) {
    const r = await terminal(override);
    assert.equal(r.code, 1);
    assert.ok(!r.keySent && !r.receiptSent);
  }
});

test("private provider Shell does not ask for receipt or claim success when dummy child fails", {skip: process.platform !== "linux"}, async () => {
  const r = await terminal({SIMULATE_FAIL: "1"});
  assert.equal(r.code, 1);
  assert.ok(r.keySent && !r.receiptSent);
  assert.ok(!r.output.includes(fakeKey));
  assert.ok(!r.output.includes("Actual receipt and same-card recovery verified"));
});
