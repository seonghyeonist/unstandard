import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { aiModels, aiPrompt, aiSchema, parseAiInput, type AiInput } from "../server/ai-contract.mts";
import { createModalProvider, syntheticAiProvider } from "../server/ai-provider.mts";
import { processAiLease } from "../server/ai-worker.mts";

const input = {schemaVersion: aiSchema, promptVersion: aiPrompt, jobId: randomUUID(), locale: "en", model: aiModels[0],
  maxOutputTokens: 600, facts: {eventType: "Asked to pause a call", goal: "Pick a time", tone: "warm", stopContact: false}} as const;
const store = {async reserve() {return "reserved" as const;}, async store() {return true;}};
const settings = {input, attempt: 1, consentVersion: "ai-v1", store, provider: syntheticAiProvider,
  env: {B2C_AI_ENABLED: "true"}};

test("AI defaults OFF and checks documented consent, schema, and stop-contact before reserving or calling", async () => {
  let calls = 0;
  const provider = {...syntheticAiProvider, async infer() {calls++; return null;}};
  assert.equal(await processAiLease({...settings, provider, env: {}}), "disabled");
  assert.equal(await processAiLease({...settings, provider, consentVersion: null}), "invalid");
  assert.equal(await processAiLease({...settings, provider, input: {...input, locale: "fr"}}), "invalid");
  assert.equal(await processAiLease({...settings, provider, input: {...input, facts: {...input.facts, stopContact: true}}}), "boundary");
  assert.equal(calls, 0);
});

test("mock handling covers bad JSON, 500, excessive output and timeout", async () => {
  const config = {url: "https://synthetic.modal.run/internal/infer", revision: "fixture-1", artifactSha256: "a".repeat(64),
    proxyKey: "synthetic", proxySecret: "synthetic"};
  for (const res of [() => new Response("{"), () => new Response("", {status: 500}), () => new Response("a".repeat(9000))]) {
    const provider = createModalProvider(config, async () => res());
    assert.equal(await processAiLease({...settings, provider}), "retryable");
  }
  const provider = {...syntheticAiProvider, async infer(request: AiInput, signal: AbortSignal) {
    const output = await syntheticAiProvider.infer(request, signal) as object;
    return {...output, content: {observation: "a".repeat(601), messageDraft: "draft", nextAction: "action"}};
  }};
  assert.equal(await processAiLease({...settings, provider}), "invalid_output");
  const timed = {...syntheticAiProvider, async infer(_request: AiInput, signal: AbortSignal) {
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    signal.throwIfAborted();
  }};
  assert.equal(await processAiLease({...settings, provider: timed, timeoutMs: 1}), "timeout");
});

test("lease store contract blocks budget, concurrent duplicates and revocation before output", async () => {
  let reserved = false;
  let allowed = true;
  let saved = 0;
  const fenced = {
    async reserve() {
      if (reserved) return "duplicate" as const;
      reserved = true;
      return "reserved" as const;
    },
    async store() {
      if (!allowed) return false;
      saved++;
      return true;
    },
  };
  assert.equal(await processAiLease({...settings, store: {...store, async reserve() {return "budget" as const;}}}), "budget");
  assert.deepEqual((await Promise.all(Array.from({length: 5}, () =>
    processAiLease({...settings, store: fenced})))).sort(), ["duplicate", "duplicate", "duplicate", "duplicate", "ready"]);
  assert.equal(saved, 1);
  reserved = false;
  const provider = {...syntheticAiProvider, async infer(request: AiInput, signal: AbortSignal) {
    allowed = false;
    return syntheticAiProvider.infer(request, signal);
  }};
  assert.equal(await processAiLease({...settings, store: fenced, provider}), "inactive");
  assert.equal(saved, 1);
});

test("twenty bilingual cases exercise the synthetic contract and four boundary blocks", async () => {
  const data = JSON.parse(await readFile(new URL("./fixtures/ai-evaluation.json", import.meta.url), "utf8"));
  assert.equal(data.length, 20);
  assert.equal(data.filter((x: {locale: string}) => x.locale === "ko").length, 10);
  let ready = 0;
  for (const {locale, ...facts} of data) {
    const request = {...input, locale, facts, jobId: randomUUID()};
    assert.ok(parseAiInput(request));
    const result = await processAiLease({...settings, input: request});
    assert.equal(result, facts.stopContact ? "boundary" : "ready");
    if (result === "ready") ready++;
  }
  assert.equal(ready, 16);
});
