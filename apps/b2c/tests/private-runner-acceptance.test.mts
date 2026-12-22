import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

test("private runner probe rejects missing inputs, reused session IDs and residual dummy", {skip: process.platform !== "linux"}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "b2c-provider-probe-"));
  const runId = "11111111-1111-4111-8111-111111111111";
  const script = fileURLToPath(new URL("../scripts/verify-private-runner.mts", import.meta.url));
  const invoke = (phase: string, env: NodeJS.ProcessEnv) => promisify(execFile)(process.execPath, [script, phase, dir, runId], {env});
  try {
    const dummy = "a".repeat(64);
    const seed = {
      B2C_PROBE_PROVIDER_SESSION_ID: "provider-seed-id", B2C_PROBE_DUMMY_SECRET: dummy,
      B2C_PROBE_EXPECT_DUMMY_SHA256: createHash("sha256").update(dummy).digest("hex"),
    };
    await assert.rejects(invoke("seed", {...seed, B2C_PROBE_PROVIDER_SESSION_ID: undefined}));
    await assert.rejects(invoke("seed", {...seed, B2C_PROBE_DUMMY_SECRET: undefined}));
    const {stdout} = await invoke("seed", seed);
    assert.ok(!stdout.includes(dummy));
    const {marker, sessionHash} = JSON.parse(stdout);
    const verify = {B2C_PROBE_PROVIDER_SESSION_ID: "provider-next-id", B2C_PROBE_EXPECT_MARKER: marker,
      B2C_PROBE_EXPECT_SEED_SHA256: sessionHash};
    await assert.rejects(invoke("verify", {...verify, B2C_PROBE_EXPECT_SEED_SHA256: undefined}));
    await assert.rejects(invoke("verify", {...verify, B2C_PROBE_EXPECT_SEED_SHA256: "b".repeat(64)}));
    await assert.rejects(invoke("verify", {...verify, B2C_PROBE_PROVIDER_SESSION_ID: seed.B2C_PROBE_PROVIDER_SESSION_ID}));
    await assert.rejects(invoke("verify", {...verify, B2C_PROBE_DUMMY_SECRET: ""}));
    await assert.rejects(invoke("verify", {...verify, B2C_PROBE_EXPECT_MARKER: "wrong"}));
    assert.equal(JSON.parse((await invoke("verify", verify)).stdout).dummyAbsent, true);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
