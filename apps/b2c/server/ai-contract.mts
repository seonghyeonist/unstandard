export const aiSchema = "ai-report.v1";
export const aiPrompt = "pv1";
export const aiModels = ["Qwen3-8B-Q4_K_M", "Qwen3-4B-Q4_K_M"] as const;
type AiModel = typeof aiModels[number];

export type AiInput = {
  schemaVersion: typeof aiSchema;
  jobId: string;
  locale: "ko" | "en";
  model: AiModel;
  promptVersion: typeof aiPrompt;
  facts: {eventType: string; goal: string; tone: "light" | "firm" | "warm"; stopContact: boolean};
  maxOutputTokens: 600;
};

export type AiOutput = {
  schemaVersion: typeof aiSchema;
  modelVersion: string;
  promptVersion: typeof aiPrompt;
  locale: "ko" | "en";
  content: {observation: string; messageDraft: string; nextAction: string};
  usage: {inputTokens: number; outputTokens: number};
  runtimeMs: number;
};

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const integer = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function parseAiInput(value: unknown): AiInput | null {
  const {schemaVersion, jobId, locale, model, promptVersion, facts, maxOutputTokens} = record(value);
  const {eventType, goal, tone, stopContact} = record(facts);
  if (schemaVersion !== aiSchema || typeof jobId !== "string" || !uuid.test(jobId) || (locale !== "ko" && locale !== "en") ||
      (model !== aiModels[0] && model !== aiModels[1]) || promptVersion !== aiPrompt || maxOutputTokens !== 600 ||
      !text(eventType, 500) || !text(goal, 500) || typeof stopContact !== "boolean" ||
      (tone !== "light" && tone !== "firm" && tone !== "warm")) return null;
  return {schemaVersion, jobId, locale, model, promptVersion, maxOutputTokens,
    facts: {eventType, goal, tone, stopContact}};
}

export function parseAiOutput(value: unknown, request: AiInput, expectedRevision: string): AiOutput | null {
  const {schemaVersion, modelVersion, promptVersion, locale, content, usage, runtimeMs} = record(value);
  const {observation, messageDraft, nextAction} = record(content);
  const {inputTokens, outputTokens} = record(usage);
  if (schemaVersion !== aiSchema || modelVersion !== expectedRevision || promptVersion !== aiPrompt ||
      locale !== request.locale || !text(observation, 600) || !text(messageDraft, 800) || !text(nextAction, 500) ||
      !integer(inputTokens, 8192) || !integer(outputTokens, request.maxOutputTokens) || !integer(runtimeMs, 180_000)) return null;
  return {schemaVersion, modelVersion: expectedRevision, promptVersion, locale: request.locale,
    content: {observation, messageDraft, nextAction}, usage: {inputTokens, outputTokens}, runtimeMs};
}
