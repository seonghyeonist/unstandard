import { aiPrompt, aiSchema, type AiInput } from "./ai-contract.mts";

export type AiProvider = {revision: string; infer(input: AiInput, signal: AbortSignal): Promise<unknown>};

export const syntheticAiProvider: AiProvider = {
  revision: "synthetic-fixture-v1",
  async infer(input, signal) {
    signal.throwIfAborted();
    const ko = input.locale === "ko";
    return {schemaVersion: aiSchema, modelVersion: this.revision, promptVersion: aiPrompt, locale: input.locale,
      content: {
        observation: input.facts.eventType,
        messageDraft: ko ? "가능한 때에 다시 이야기할 시간을 정하고 싶어." : "Could we agree on a time to talk when you’re free?",
        nextAction: ko ? "상대가 원한다면 시간을 한 번 제안하세요." : "Offer one time if the other person wants to talk.",
      }, usage: {inputTokens: 0, outputTokens: 0}, runtimeMs: 0};
  },
};

export function createModalProvider(config: {url: string; revision: string; artifactSha256: string;
  proxyKey: string; proxySecret: string}, send = fetch): AiProvider {
  const endpoint = new URL(config.url);
  if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".modal.run") ||
      endpoint.pathname !== "/internal/infer" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !/^[a-f\d]{64}$/.test(config.artifactSha256) || !config.revision || !config.proxyKey || !config.proxySecret) {
    throw new Error("invalid_ai_provider_config");
  }
  return {
    revision: config.revision,
    async infer(input, signal) {
      const response = await send(endpoint, {method: "POST", redirect: "error", signal,
        headers: {"Content-Type": "application/json", "Modal-Key": config.proxyKey,
          "Modal-Secret": config.proxySecret, "X-Model-SHA256": config.artifactSha256}, body: JSON.stringify(input)});
      if (!response.ok) throw new Error("ai_provider_error");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("ai_provider_empty");
      const decoder = new TextDecoder("utf-8", {fatal: true});
      let payload = "";
      let size = 0;
      try {
        for (;;) {
          const fragment = await reader.read();
          if (fragment.done) break;
          size += fragment.value.length;
          if (size > 8192) throw new Error("ai_provider_response_too_large");
          payload += decoder.decode(fragment.value, {stream: true});
        }
        return JSON.parse(payload + decoder.decode());
      } finally {
        await reader.cancel().catch(() => {});
      }
    },
  };
}
