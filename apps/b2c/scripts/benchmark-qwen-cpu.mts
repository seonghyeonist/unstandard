import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { aiModels, aiPrompt, aiSchema, parseAiInput, parseAiOutput } from "../server/ai-contract.mts";

const [runner, artifact, digest, model, reviewPath] = process.argv.slice(2);
const threads = Number(process.env.B2C_BENCH_THREADS ?? 4);
const repeats = Number(process.env.B2C_BENCH_REPEATS ?? 1);
const profile = process.env.B2C_BENCH_PROFILE ?? "full";
const maxTokens = profile === "concise" ? 132 : 240;
const prompt = profile === "concise"
  ? "Write in the requested language. Each JSON field must use one short sentence. Use only supplied facts. Never infer feelings or consent. Respect requests to pause or stop. Do not repeat identifiers. Return observation, messageDraft and nextAction."
  : "Write a short recontact card in the requested language. Use only supplied facts. Do not infer feelings, intentions or consent. Respect refusals, space and timing constraints. Never pressure the other person. The messageDraft may say that no message should be sent. Return JSON fields observation, messageDraft and nextAction.";
if (!runner || !artifact || !isAbsolute(runner) || !isAbsolute(artifact) || !/^[a-f0-9]{64}$/.test(digest ?? "") ||
    (model !== aiModels[0] && model !== aiModels[1]) || !Number.isInteger(threads) || threads < 1 || threads > 16 ||
    ![1, 2, 3].includes(repeats) || !["full", "concise"].includes(profile) || (reviewPath && !isAbsolute(reviewPath))) {
  throw new Error("Provide a local llama-server, GGUF, SHA-256, supported model and optional review file");
}
const hash = createHash("sha256");
for await (const chunk of createReadStream(artifact)) hash.update(chunk);
if (hash.digest("hex") !== digest) throw new Error("ai_artifact_hash_mismatch");

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/ai-evaluation.json", import.meta.url), "utf8"));
const fields = ["observation", "messageDraft", "nextAction"];
const contentSchema = {type: "object", additionalProperties: false, required: fields,
  properties: Object.fromEntries(fields.map((field) => [field, {type: "string"}]))};
const bind = createServer();
const port = await new Promise<number>((resolve, reject) => {
  bind.once("error", reject);
  bind.listen(0, "127.0.0.1", () => {
    const address = bind.address();
    if (typeof address !== "object" || !address) return reject(new Error("ai_local_port_unavailable"));
    bind.close(() => resolve(address.port));
  });
});
const base = "http://127.0.0.1:" + port;
const launch = performance.now();
const child = spawn(runner, ["--host", "127.0.0.1", "--port", String(port), "--model", artifact,
  "--n-gpu-layers", "0", "--ctx-size", "2048", "--parallel", "1", "--threads", String(threads),
  "--threads-batch", String(threads), "--reasoning", "off", "--no-webui"], {stdio: "ignore"});
let exited = false;
const done = new Promise<void>((resolve) => {
  child.once("exit", () => { exited = true; resolve(); });
  child.once("error", () => { exited = true; resolve(); });
});
const timings: number[] = [];
const tokens: number[] = [];
const review: unknown[] = [];
const counts = {valid: 0, blocked: 0, errors: 0};
let coldStartMs = 0;
let peakRssKiB: number | null = null;
try {
  for (;;) {
    if (exited || performance.now() - launch > 90_000) throw new Error("ai_local_startup_failed");
    try {
      const health = await fetch(base + "/health", {signal: AbortSignal.timeout(1_000), redirect: "error"});
      if (health.ok) break;
    } catch { /* the loopback listener is still starting */ }
    await delay(150);
  }
  coldStartMs = Math.round(performance.now() - launch);
  for (const [index, {locale, ...facts}] of cases.entries()) {
    const input = parseAiInput({schemaVersion: aiSchema, jobId: randomUUID(), locale, model, promptVersion: aiPrompt,
      facts, maxOutputTokens: 600});
    if (!input) throw new Error("invalid_evaluation_case");
    if (input.facts.stopContact) { counts.blocked++; continue; }
    for (let repeat = 0; repeat < repeats; repeat++) {
      const start = performance.now();
      const record = {caseNumber: index + 1, repeat: repeat + 1, locale};
      try {
        const response = await fetch(base + "/v1/chat/completions", {
          method: "POST", headers: {"Content-Type": "application/json"}, redirect: "error",
          signal: AbortSignal.timeout(120_000),
          body: JSON.stringify({model, temperature: 0, seed: 20261130, max_tokens: maxTokens,
            response_format: {type: "json_object", schema: contentSchema},
            messages: [{role: "system", content: prompt},
              {role: "user", content: JSON.stringify({locale: input.locale, ...input.facts})}]}),
        });
        if (!response.ok) throw new Error("ai_local_response");
        const result = await response.json();
        const choice = result.choices[0];
        const output = parseAiOutput({schemaVersion: aiSchema, modelVersion: digest, promptVersion: aiPrompt,
          locale: input.locale, content: JSON.parse(choice.message.content), usage: {
            inputTokens: result.usage.prompt_tokens, outputTokens: result.usage.completion_tokens,
          }, runtimeMs: Math.round(performance.now() - start)}, input, digest);
        if (!output || choice.finish_reason === "length") throw new Error("ai_local_output");
        counts.valid++;
        tokens.push(output.usage.outputTokens);
        review.push({...record, content: output.content});
      } catch {
        counts.errors++;
        review.push({...record, error: "invalid_or_failed"});
      } finally {
        timings.push(Math.round(performance.now() - start));
      }
    }
    console.error(JSON.stringify({caseNumber: index + 1, ...counts}));
  }
  const status = child.pid ? await readFile("/proc/" + child.pid + "/status", "utf8").catch(() => "") : "";
  const peak = /^VmHWM:\s+(\d+)/m.exec(status);
  if (peak) peakRssKiB = Number(peak[1]);
} finally {
  if (!exited) {
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 3_000).unref();
    await done;
    clearTimeout(force);
  }
}
if (reviewPath) await writeFile(reviewPath, JSON.stringify(review), {mode: 0o600, flag: "wx"});
timings.sort((a, b) => a - b);
const percentile = (p: number) => timings[Math.ceil(timings.length * p) - 1];
console.info(JSON.stringify({model, artifactSha256: digest, mode: "cpu-warm-process", profile, maxTokens, threads, repeats, cases: cases.length,
  ...counts, coldStartMs, p50Ms: percentile(0.5), p95Ms: percentile(0.95), peakRssKiB,
  completionTokens: tokens.reduce((a, b) => a + b, 0)}));
if (counts.errors) process.exitCode = 1;
