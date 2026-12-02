import { parseAiInput, parseAiOutput, type AiOutput } from "./ai-contract.mts";
import type { AiProvider } from "./ai-provider.mts";

export interface AiLeaseStore {
  // These transitions must atomically fence by attempt and check owner, consent, entitlement, and budget.
  reserve(jobId: string, attempt: number): Promise<"reserved" | "budget" | "inactive" | "duplicate">;
  store(jobId: string, attempt: number, output: AiOutput): Promise<boolean>;
}

export async function processAiLease(settings: {
  env?: NodeJS.ProcessEnv; input: unknown; consentVersion: unknown; attempt: number; store: AiLeaseStore;
  provider: AiProvider; timeoutMs?: number;
}) {
  if ((settings.env ?? process.env).B2C_AI_ENABLED !== "true") return "disabled";
  const input = parseAiInput(settings.input);
  if (!input || settings.consentVersion !== "ai-v1" || ![1, 2, 3].includes(settings.attempt)) return "invalid";
  // Declined contact is handled by the deterministic card, without forwarding its facts to the provider.
  if (input.facts.stopContact) return "boundary";
  const reserved = await settings.store.reserve(input.jobId, settings.attempt);
  if (reserved !== "reserved") return reserved;
  const signal = AbortSignal.timeout(settings.timeoutMs ?? 20_000);
  try {
    const value = await settings.provider.infer(input, signal);
    signal.throwIfAborted();
    const output = parseAiOutput(value, input, settings.provider.revision);
    if (!output) return "invalid_output";
    return await settings.store.store(input.jobId, settings.attempt, output) ? "ready" : "inactive";
  } catch {
    return signal.aborted ? "timeout" : "retryable";
  }
}
