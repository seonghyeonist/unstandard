import {mailbox} from "./support.mts";

// Review model only. The caller would have to supply a verified identity and
// resolve ownership server-side. No claim from a URL or email authorizes action.
type SupportRole = "buyer" | "partner";
type Purpose = "billing" | "access" | "delete";
export function reviewInquiry(actor: {role: SupportRole; memberId: string} | null,
  ownerId: string, purpose: Purpose) {
  if (!actor || !ownerId || actor.memberId !== ownerId) return "deny";
  if (purpose === "billing") return actor.role === "buyer" ? "billing_review" : "deny";
  if ((actor.role === "buyer" || actor.role === "partner") && (purpose === "access" || purpose === "delete"))
    return "privacy_review";
  return "deny";
}

export function merchantReview(ko: boolean, support?: string) {
  const t = (en: string, kr: string) => ko ? kr : en;
  const address = mailbox(support);
  const title = t("Conversation Card", "대화 카드");
  const contact = (subject: string) => address
    ? `<a href="mailto:${address}?subject=${encodeURIComponent("UNSTANDARD " + subject)}">${subject}</a>` : subject;
  return `<!doctype html><html lang="${ko ? "ko" : "en"}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><meta name="robots" content="noindex,nofollow">
<title>${title} · UNSTANDARD</title>
<main><header><strong>UNSTANDARD</strong> · <a href="/merchant-review?lang=${ko ? "en" : "ko"}">${ko ? "English" : "한국어"}</a>
<p>${t("Internal draft · Sales closed", "내부 검토안 · 판매 중지")}</p></header>
<h1>${title}</h1>
<p>${t("After a disagreement, pick a time to talk again. Six free questions help you decide what matters. A personal card gives you a way to start.", "다툰 뒤 대화를 다시 시작할 시간을 정해 보세요. 무료 질문 여섯 개로 중요한 것을 정리하고 개인 카드에서 첫마디를 살펴볼 수 있어요.")}</p>
<blockquote>${t("I need a break tonight. Could we pick a time tomorrow to finish our conversation?", "오늘 밤은 좀 쉬고 싶어. 내일 언제 이야기를 마저 할지 같이 정할까?")}</blockquote>
<h2>${t("Price and access", "가격과 이용 기간")}</h2>
<p>${t("USD 8.99 before tax, once. No renewal. After payment verification, one buyer can use a personal card and invite one person they know for free. Access runs for 14 days from payment. The buyer keeps the card if the guest declines or stays silent.", "세전 미화 8.99달러 단건이며 자동 갱신은 없어요. 결제 확인 후 구매자 한 명이 개인 카드를 쓰고 아는 사람 한 명을 무료로 초대할 수 있어요. 이용 기간은 결제일부터 14일이며 상대가 거절하거나 응답하지 않아도 구매자는 카드를 계속 쓸 수 있어요.")}</p>
<h2>${t("Eligibility and consent", "이용 자격과 동의")}</h2>
<p>${t("Proposed for adult buyers and adult guests only. No country is open for enrollment. Guests choose whether to join. Sharing an agreement requires both people to accept the same option. This tool offers conversation prompts, without matchmaking, therapy or AI.", "구매자와 초대 상대 모두 성인인 경우만을 대상으로 준비하고 있어요. 현재 참여를 받는 국가는 없어요. 초대 상대는 자유롭게 참여를 결정하며 양측이 같은 제안을 수락해야 합의가 공유돼요. 대화 예시를 제공하며 매칭·치료·AI 기능은 없어요.")}</p>
<h2>${contact(t("Purchase help and refunds", "구매 문의와 환불"))}</h2>
<p>${t("Buyers can report duplicate charges, missing access or a withdrawal request from their checkout email. Polar processes refunds. A confirmed full refund ends access for both people. Applicable statutory rights remain in force.", "구매자는 결제 이메일로 중복 결제·접근 오류·철회 요청을 접수할 수 있어요. 환불은 Polar를 통해 처리하며 전액 환불이 확인되면 양측의 이용이 종료돼요. 관련 법령상 권리는 유지돼요.")}</p>
<h2>${contact(t("Ask about my data", "내 정보 열람·삭제 문의"))}</h2>
<p>${t("We use purchase records for access and recovery and process selections and time zones to create cards. Access expiry and record deletion follow separate schedules. Guests may ask about their own data without the buyer’s email. Requests require separate verification and do not grant access to another person’s answers.", "접근·복구를 위해 거래 기록을 이용하고 카드 제공을 위해 선택지와 시간대를 처리해요. 이용 만료와 기록 삭제 시점은 달라요. 초대 상대는 구매자 이메일 없이 본인 정보에 관해 문의할 수 있어요. 열람·삭제에는 별도 본인 확인이 필요하며 상대방 답변에 접근할 권리는 생기지 않아요.")}</p>
<p>${t("Never send card details, passwords, answers or private links.", "카드 정보·비밀번호·답변·비공개 링크는 보내지 마세요.")}</p>
<p>${address ?? t("Support address pending verification.", "지원 주소 인증 대기 중이에요.")}</p>
</main></html>`;
}

// Opt-in only. A malformed review configuration must never start a normal
// checkout. Run before opening any database pool.
export function merchantReviewKey(env: NodeJS.ProcessEnv, mode?: string, checkoutEnabled?: boolean) {
  if (env.B2C_MERCHANT_REVIEW === undefined) return undefined;
  const key = env.B2C_SANDBOX_ACCESS_KEY;
  if (env.B2C_MERCHANT_REVIEW !== "closed" || mode !== "sandbox" || checkoutEnabled !== false ||
      !key || !/^[a-f0-9]{64}$/i.test(key)) throw Error("invalid_merchant_review_config");
  return key;
}
