import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const interval = Number(process.env.B2C_PURGE_RETRY_MS ?? 60_000);
if (!Number.isInteger(interval) || interval < 50 || interval > 300_000 || !process.env.B2C_RELATIONSHIP_LINEAGE) {
  throw new Error("relationship_maintenance_config_invalid");
}
const purge = fileURLToPath(new URL("./purge-relationships.mts", import.meta.url));
function run(command: "purge" | "checkpoint") {
  return new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [purge, command], {stdio: ["ignore", "inherit", "ignore"]});
    child.once("error", () => resolve(1));
    child.once("close", (code) => resolve(code ?? 1));
  });
}
for (let attempt = 1; attempt <= 3; attempt++) {
  const status = await run("purge");
  console.info(JSON.stringify({event: "relationship_maintenance_attempt", attempt, status}));
  if (status !== 75 || attempt === 3) {
    // PostgreSQL may have committed earlier batches, or SQLite may be ahead after
    // a rollback. Emit an observation even when the maintenance run fails.
    const checkpointStatus = await run("checkpoint");
    console.info(JSON.stringify({event: "relationship_maintenance_finished", attempt, status, checkpointStatus}));
    process.exitCode = status || checkpointStatus;
    break;
  }
  await delay(interval);
}
