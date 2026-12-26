import {readFileSync} from "node:fs";
import {probe, start} from "./runtime.mjs";
async function main() {
  const role = process.argv[2];
  if (role === "probe") return probe(process.env);
  process.env.B2C_REVISION = readFileSync("/app/product.sha","utf8");
  return start(role, process.env);
}
main().catch(() => {
  console.error("isolated_rehearsal_failed");
  process.exitCode = 78;
});
