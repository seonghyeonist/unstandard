export const personalCardVersion = 1;
const hour = 3_600_000;

export type CardInput = {
  event: string;
  request: string;
  concession: string;
  waitHours: number;
  waitedMinutes?: number;
  tone: "light" | "firm" | "warm";
  locale: "en" | "ko";
  timeZone: string;
  stopContact: boolean;
};

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64 || !/^[A-Za-z][A-Za-z_+\d-]*(?:\/[A-Za-z_+\d-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", {timeZone: value});
    return true;
  } catch {
    return false;
  }
}

export function parseCardInput(input: unknown): CardInput | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const {event, request, concession, waitHours, waitedMinutes, tone, locale, timeZone, stopContact} =
    input as Record<string, unknown>;
  const phrase = (value: unknown): value is string => typeof value === "string" &&
    value.trim().length > 0 && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value);
  const within = (value: unknown, min: number, max: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  if (!phrase(event) || !phrase(request) || !phrase(concession) || !within(waitHours, 1, 72) ||
      (waitedMinutes !== undefined && !within(waitedMinutes, 0, 20_160)) ||
      (tone !== "light" && tone !== "firm" && tone !== "warm") || (locale !== "en" && locale !== "ko") ||
      !isTimeZone(timeZone) || typeof stopContact !== "boolean") return null;
  return {event: event.trim(), request: request.trim(), concession: concession.trim(), waitHours,
    waitedMinutes, tone, locale, timeZone, stopContact};
}

const boundary = /\b(?:no[ -]contact|(?:do not|don't|don’t|stop) (?:contact(?:ing)?|text(?:ing)?|call(?:ing)?|messag(?:e|ing))|leave me alone|blocked me|asked me not to (?:contact|call|text|message)|(?:doesn’t|doesn't|does not) want (?:me to contact|to (?:talk|hear from me))|(?:won't|won’t|refused to) (?:reply|respond|talk))\b|연락\s*(?:은\s*)?(?:하지\s*말|그만|중단|거부|하지\s*않)|연락\s*을?\s*원하지\s*않|답(?:장|변)\s*(?:거부|안\s*하|하지\s*않)|차단했|대화\s*(?:거부|하고\s*싶지)/iu;

export function generatePersonalCard(input: CardInput, referenceTime: Date) {
  const {locale, timeZone, event, request, concession, tone, waitHours, waitedMinutes} = input;
  const deadline = new Date(+referenceTime + waitHours * hour).toISOString();
  const stop = input.stopContact || boundary.test([event, request, concession].join(" "));
  const ko = locale === "ko";
  const wording = stop
    ? ko
      ? {light: "여기서 멈추자.", firm: "상대가 요청한 경계를 지키고 더 연락하지 않겠다.", warm: "아쉬운 마음이 있어도 상대에게 공간을 주겠다."}
      : {light: "I can leave this here.", firm: "I’ll respect the boundary and stop reaching out.", warm: "I can give them space, even if this feels unfinished."}
    : ko
      ? {light: `가능한지 가볍게 물어보고 싶어. 내 부탁은 ‘${request}’야. 난 ‘${concession}’까지는 할 수 있어.`,
         firm: `내가 원하는 건 ‘${request}’야. 내가 조정할 수 있는 부분은 ‘${concession}’이야. 어려우면 그대로 알려줘.`,
         warm: `우리 둘 다 부담이 덜한 방법을 찾고 싶어. 내 부탁은 ‘${request}’이고, 나는 ‘${concession}’까지 맞출 수 있어.`}
      : {light: `Quick check. Here’s what I’d like: “${request}.” Here’s what I can offer: “${concession}.” Does that suit you?`,
         firm: `Here’s what I’m asking for: “${request}.” What I can offer is “${concession}.” If that doesn’t work for you, please say so.`,
         warm: `I’d like to find something that feels manageable for both of us. My request is “${request}.” On my side, I can offer “${concession}.”`};
  const guidance = stop
    ? [ko ? "이 문장은 나만 보는 메모예요. 메시지나 초대를 보내지 마세요." : "Keep these notes for yourself. Do not send a message or an invitation."]
    : ko
      ? ["시간을 정했다면 캘린더에 직접 저장하세요.", "답이 모호하고 상대가 대화를 원한다면 대체 시간을 한 번만 제안하세요.", "답이 없거나 상대가 더는 연락을 원치 않으면 추가 메시지나 초대를 보내지 마세요."]
      : ["If you settle on a time, add it to your calendar.", "If the reply is unclear and they’re open to talking, offer one alternative time.", "If they don’t reply or ask for space, stop sending messages and invitations."];
  return {templateVersion: personalCardVersion, locale, timeZone, observation: event, request, concession, tone,
    wording, guidance, stopContact: stop, deadline, waitedMinutes: waitedMinutes ?? null};
}
