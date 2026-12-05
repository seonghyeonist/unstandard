import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {replayNeonRecovery} from "../server/recovery-replay.mts";

const [mode, path, ...options] = process.argv.slice(2);
const rehearsal = options.length === 1 && options[0] === "--rehearsal";
if (mode !== "--execute" || !path || (options.length && !rehearsal) || process.env.B2C_RECOVERY_CONFIRM !== "isolated-neon-replay") {
  throw new Error("Use --execute <approval.json> [--rehearsal] with B2C_RECOVERY_CONFIRM=isolated-neon-replay");
}
const revision = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
if (execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {encoding: "utf8"}).trim()) {
  throw new Error("recovery_checkout_not_clean");
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

try {
  const approval = JSON.parse(readFileSync(path, "utf8"));
  const keyHex = required("B2C_RECOVERY_LEDGER_KEY");
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error("recovery_invalid_ledger_key");
  const result = await replayNeonRecovery({
    ...approval,
    connectionString: required("B2C_RECOVERY_DATABASE_URL"),
    neonApiKey: required("B2C_RECOVERY_NEON_API_KEY"),
    operatorToken: required("B2C_RECOVERY_OPERATOR_TOKEN"),
    ledgerKey: Buffer.from(keyHex, "hex"),
  }, revision, rehearsal, evidence => {
    console.error(JSON.stringify({event: "recovery_replay_committed", revision, ...evidence}));
  });
  console.info(JSON.stringify(result));
} catch (error) {
  const code = error instanceof Error && /^recovery_[a-z_]+$/.test(error.message)
    ? error.message : "recovery_replay_failed";
  console.error(code);
  process.exitCode = 1;
}
