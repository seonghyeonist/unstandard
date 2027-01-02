// Mounted at /app/probe.mjs in a disposable, networkless product container.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, chmodSync, readFileSync, writeFileSync} from "node:fs";
import {hostname} from "node:os";
import {openRecoveryLedger, recoveryScope} from "./scripts/private-recovery-mail.mts";

const [mode, runId] = process.argv.slice(2);
const scope = {runId, inbox: "buyer@example.invalid", sender: "sender@example.invalid",
  origin: "https://probe.example.test", revision: "a".repeat(40)};
const env = {...process.env, B2C_PROBE_PROVIDER_SESSION_ID: hostname()};
if (mode === "seed") {
  chmodSync("/slot", 0o700);
  env.B2C_PROBE_DUMMY_SECRET = readFileSync("/dummy", "utf8");
  writeFileSync("/slot/scope.sha256", recoveryScope(scope), {mode: 0o600, flag: "wx"});
  await (await openRecoveryLedger("/slot", scope))();
} else {
  assert.equal(existsSync("/dummy"), false);
  await assert.rejects(openRecoveryLedger("/slot", scope), /attempt_already_reserved/);
}
execFileSync(process.execPath, ["scripts/verify-private-runner.mts", mode, "/slot", runId], {env, stdio: "inherit"});
