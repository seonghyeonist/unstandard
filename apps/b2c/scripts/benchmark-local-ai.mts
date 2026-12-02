import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { aiModels, aiPrompt, aiSchema, parseAiInput, parseAiOutput } from "../server/ai-contract.mts";

const [runner, artifact, expectedSha, model] = process.argv.slice(2);
if (!runner?.startsWith("/") || !artifact?.startsWith("/") || !/^[a-f0-9]{64}$/.test(expectedSha ?? "") ||
    (model !== aiModels[0] && model !== aiModels[1])) {
  throw new Error("Provide an absolute CPU runner path, local GGUF path, SHA-256, and supported Qwen model ID");
}
const hash = createHash("sha256");
for await (const chunk of createReadStream(artifact)) hash.update(chunk);
if (hash.digest("hex") !== expectedSha) throw new Error("ai_artifact_hash_mismatch");
const cases = JSON.parse(await readFile(new URL("../tests/fixtures/ai-evaluation.json", import.meta.url), "utf8"));
const timings: number[] = [];
let valid = 0;
let blocked = 0;
let errors = 0;
const outputFor = (input: unknown) => new Promise<string>((resolve, reject) => {
  // The adapter's stdin/stdout use the documented JSON contract. CPU only and no network setup.
  const child = spawn(runner, ["--model", artifact, "--gpu-layers", "0", "--revision", expectedSha], {
    stdio: ["pipe", "pipe", "ignore"], timeout: 120_000, killSignal: "SIGKILL",
  });
  let size = 0;
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > 8192) child.kill("SIGKILL");
    else chunks.push(chunk);
  });
  child.once("error", reject);
  child.stdin.on("error", reject);
  child.once("close", (code) => code === 0 && size <= 8192 ?
    resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error("benchmark_adapter_failed")));
  child.stdin.end(JSON.stringify(input));
});
for (const {locale, ...facts} of cases) {
  const input = parseAiInput({schemaVersion: aiSchema, jobId: randomUUID(), locale, model, promptVersion: aiPrompt,
    facts, maxOutputTokens: 600});
  if (!input) throw new Error("invalid_evaluation_case");
  if (input.facts.stopContact) {blocked++; continue;}
  for (let repeat = 0; repeat < 3; repeat++) {
    const start = performance.now();
    try {
      const raw = await outputFor(input);
      if (parseAiOutput(JSON.parse(raw), input, expectedSha)) valid++;
      else errors++;
    } catch {
      errors++;
    } finally {
      timings.push(Math.round(performance.now() - start));
    }
  }
}
timings.sort((a, b) => a - b);
const percentile = (p: number) => timings[Math.ceil(timings.length * p) - 1];
console.info(JSON.stringify({model, artifactSha256: expectedSha, mode: "cold-process", valid, blocked, errors,
  p50Ms: percentile(0.5), p95Ms: percentile(0.95)}));
if (errors) process.exitCode = 1;
