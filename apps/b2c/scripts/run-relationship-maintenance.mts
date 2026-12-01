import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const interval = Number(process.env.B2C_PURGE_RETRY_MS ?? 60_000);
if (!Number.isInteger(interval) || interval < 50 || interval > 300_000 || !process.env.B2C_RELATIONSHIP_LINEAGE) {
  throw new Error("relationship_maintenance_config_invalid");
}
const purge = fileURLToPath(new URL("./purge-relationships.mts", import.meta.url));
for (let attempt = 1; attempt <= 3; attempt++) {
  const status = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, [purge, "purge"], {stdio: "inherit"});
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
  console.info(JSON.stringify({event: "relationship_maintenance_attempt", attempt, status}));
  if (status !== 75 || attempt === 3) {
    process.exitCode = status;
    break;
  }
  await delay(interval);
}
