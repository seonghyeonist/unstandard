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
const fakeResendReceipt = "33333333-3333-4333-8333-333333333333";
const fakeReceipt = origin + "/recover?lang=ko#token=DUMMY_RECEIPT_123";
const keyPrompt = "Paste the temporary Resend Sending Access key";
const receiptPrompt = "paste its complete recovery URL";
const fakeNode = `#!/usr/bin/env bash
set -eu
[[ ! -t 0 && "$B2C_TEST_RESEND_KEY" == re_DUMMY_SECRET_123 && "$B2C_TEST_MAIL_FROM" == rehearsal@unstandard.app ]] || exit 81
printf '%s\\n' "SHOULD_NOT_LOG_$B2C_TEST_RESEND_KEY" >&2
printf '%s\\n' "SHOULD_NOT_LOG_$B2C_TEST_RESEND_KEY"
if [[ \${SIMULATE_FAIL:-} == 1 ]]; then exit 82; fi
receipt_id='33333333-3333-4333-8333-333333333333'
if [[ \${SIMULATE_BAD_RECEIPT:-} == 1 ]]; then receipt_id="$B2C_TEST_RESEND_KEY"; fi
accepted='{"revision":"'$GITHUB_SHA'","resendAccepted":1,"providerReceiptId":"'$receipt_id'"}'
if [[ \${SIMULATE_FOREIGN_ACCEPTED:-} == 1 ]]; then printf '%s\\n' "\${accepted/$GITHUB_SHA/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab}"; fi
printf '%s\\n' "$accepted"
if [[ \${SIMULATE_FAIL_AFTER_ACCEPT:-} == 1 ]]; then exit 85; fi
if [[ \${SIMULATE_DUPLICATE_ACCEPTED:-} == 1 ]]; then printf '%s\\n' "$accepted"; fi
waiting='{"revision":"'$GITHUB_SHA'","resendAccepted":1,"providerReceiptId":"'$receipt_id'","waitingForPrivateInboxReceipt":true}'
if [[ \${SIMULATE_FOREIGN_WAITING:-} == 1 ]]; then printf '%s\\n' "\${waiting/$GITHUB_SHA/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab}"; fi
printf '%s\\n' "$waiting"
if [[ \${SIMULATE_DUPLICATE_WAITING:-} == 1 ]]; then printf '%s\\n' "$waiting"; fi
IFS= read -r receipt || exit 83
[[ "$receipt" == "$B2C_ORIGIN/recover?lang=ko#token=DUMMY_RECEIPT_123" ]] || exit 84
printf '%s\\n' "SHOULD_NOT_LOG_$receipt"
closed='{"revision":"'$GITHUB_SHA'","privateLoopbackClosed":true,"providerTeardownRequired":true}'
if [[ \${SIMULATE_EARLY_CLOSE:-} == 1 ]]; then printf '%s\\n' "$closed"; fi
if [[ \${SIMULATE_MISMATCHED_RECEIPT:-} == 1 ]]; then receipt_id='44444444-4444-4444-8444-444444444444'; fi
verified='{"revision":"'$GITHUB_SHA'","transport":"resend","resendAccepted":1,"providerReceiptId":"'$receipt_id'","privateReceiptClaimVerified":true,"simultaneousClaims":[200,404],"replay":404,"sameCard":true,"expiredAfter15m":404,"expiry":"same-fixture-clock-advanced-local-capture"}'
printf '%s\\n' "$verified"
if [[ \${SIMULATE_DUPLICATE_VERIFIED:-} == 1 ]]; then printf '%s\\n' "$verified"; fi
if [[ \${SIMULATE_FOREIGN_CLOSED:-} == 1 ]]; then printf '%s\\n' "\${closed/$GITHUB_SHA/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab}"; fi
printf '%s\\n' "$closed"
if [[ \${SIMULATE_DUPLICATE_CLOSED:-} == 1 ]]; then printf '%s\\n' "$closed"; fi
:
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
      B2C_TEST_INBOX: "approved.synthetic+test@gmail.com", GITHUB_SHA: "a".repeat(40),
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
  assert.ok(r.output.includes("Resend accepted receipt ID: " + fakeResendReceipt));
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


test("private shell suppresses malformed provider receipts and refuses mismatched or out-of-order proof", {skip: process.platform !== "linux"}, async () => {
  for (const flag of ["SIMULATE_BAD_RECEIPT", "SIMULATE_DUPLICATE_ACCEPTED", "SIMULATE_DUPLICATE_WAITING", "SIMULATE_EARLY_CLOSE",
    "SIMULATE_MISMATCHED_RECEIPT", "SIMULATE_DUPLICATE_VERIFIED", "SIMULATE_DUPLICATE_CLOSED"]) {
    const r = await terminal({[flag]: "1"});
    assert.equal(r.code, 1, flag);
    assert.ok(!r.output.includes("Actual receipt and same-card recovery verified"), flag);
    assert.ok(!r.output.includes(fakeKey), flag);
    assert.ok(!r.output.includes(fakeReceipt), flag);
    if (flag === "SIMULATE_BAD_RECEIPT") assert.ok(!r.receiptSent && !r.output.includes("Resend accepted receipt ID:"), flag);
  }
});


test("known provider acceptance survives later worker failure without requesting another receipt", {skip: process.platform !== "linux"}, async () => {
  const r = await terminal({SIMULATE_FAIL_AFTER_ACCEPT: "1"});
  assert.equal(r.code, 1);
  assert.ok(r.keySent && !r.receiptSent);
  assert.ok(r.output.includes("Resend accepted receipt ID: " + fakeResendReceipt));
  assert.ok(!r.output.includes("Actual receipt and same-card recovery verified"));
  assert.ok(!r.output.includes(fakeKey) && !r.output.includes(fakeReceipt));
});

test("foreign revision markers invalidate an otherwise complete proof", {skip: process.platform !== "linux"}, async () => {
  for (const flag of ["SIMULATE_FOREIGN_ACCEPTED", "SIMULATE_FOREIGN_WAITING", "SIMULATE_FOREIGN_CLOSED"]) {
    const result = await terminal({[flag]: "1"});
    assert.equal(result.code, 1, flag);
    assert.ok(!result.output.includes("Actual receipt and same-card recovery verified"));
    assert.ok(!result.output.includes(fakeKey) && !result.output.includes(fakeReceipt));
    if (flag !== "SIMULATE_FOREIGN_CLOSED") assert.ok(!result.receiptSent);
  }
});

test("private shell refuses non-Gmail or malformed recipient before requesting a key", {skip: process.platform !== "linux"}, async()=>{
  for(const inbox of ["approved@example.test","a..b@gmail.com","x".repeat(246)+"@gmail.com"]){
    const result=await terminal({B2C_TEST_INBOX:inbox});
    assert.equal(result.code,1);
    assert.ok(!result.keySent && !result.receiptSent);
  }
});
