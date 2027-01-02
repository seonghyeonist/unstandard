// Run only on the explicitly selected Linux cloud execution provider. No provider calls.
import {createHash, randomUUID} from "node:crypto";
import {constants} from "node:fs";
import {open, realpath} from "node:fs/promises";
import {isAbsolute, join} from "node:path";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function main() {
  const [mode, slot, runId] = process.argv.slice(2);
  const id = process.env.B2C_PROBE_PROVIDER_SESSION_ID;
  const dummy = process.env.B2C_PROBE_DUMMY_SECRET;
  const dummyDigest = process.env.B2C_PROBE_EXPECT_DUMMY_SHA256;
  if (process.platform !== "linux" || process.argv.length !== 5 ||
      (mode !== "seed" && mode !== "verify") ||
      !slot || !isAbsolute(slot) || await realpath(slot) !== slot ||
      !runId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId) ||
      !id || !/^[A-Za-z0-9._:/-]{8,200}$/.test(id)) throw new Error("invalid_probe_inputs");
  const dir = await open(slot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const st = await dir.stat();
    if (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) throw new Error("probe_slot_not_private");
    const file = join("/proc/self/fd/" + dir.fd, "private-runner-acceptance.json");
    const idDigest = digest(id);
    if (mode === "seed") {
      if (!dummy || !/^[a-f0-9]{64}$/.test(dummy) || !dummyDigest || digest(dummy) !== dummyDigest)
        throw new Error("probe_secret_not_injected");
      const marker = randomUUID();
      const fd = await open(file, "wx", 0o600);
      try {
        await fd.writeFile(JSON.stringify({version: 1, runId, marker, seedSessionHash: idDigest}) + "\n");
        await fd.sync();
      } finally { await fd.close(); }
      await dir.sync();
      console.info(JSON.stringify({phase: mode, marker, sessionHash: idDigest, dummyPresent: true}));
    } else {
      if (Object.hasOwn(process.env, "B2C_PROBE_DUMMY_SECRET")) throw new Error("probe_secret_still_exposed");
      const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const fileStat = await fd.stat();
        if (!fileStat.isFile() || fileStat.uid !== st.uid || (fileStat.mode & 0o077) !== 0 ||
            fileStat.nlink !== 1 || fileStat.size < 100 || fileStat.size > 512) throw new Error("invalid_probe_marker");
        const data = JSON.parse(await fd.readFile("utf8"));
        if (data.version !== 1 || data.runId !== runId || typeof data.marker !== "string" ||
            data.marker !== process.env.B2C_PROBE_EXPECT_MARKER ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.marker) ||
            typeof data.seedSessionHash !== "string" ||
            data.seedSessionHash !== process.env.B2C_PROBE_EXPECT_SEED_SHA256 ||
            !/^[a-f0-9]{64}$/.test(data.seedSessionHash) || data.seedSessionHash === idDigest)
          throw new Error("probe_session_or_marker_mismatch");
        console.info(JSON.stringify({phase: mode, marker: data.marker, sessionHash: idDigest,
          seedSessionHash: data.seedSessionHash, dummyAbsent: true}));
      } finally { await fd.close(); }
    }
  } finally { await dir.close(); }
}

main().catch(() => {
  console.error("private_runner_acceptance_failed");
  process.exitCode = 1;
});
