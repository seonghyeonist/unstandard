export function mailbox(value?: string) {
  return value && value.length <= 254 && /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)
    ? value : undefined;
}

export function renderHelp(ko: boolean, address?: string) {
  const contact = mailbox(address);
  const lang = ko ? "ko" : "en";
  const t = (en: string, kr: string) => ko ? kr : en;
  const title = t("Purchase help", "구매 도움말");
  const link = (subject: string) => contact
    ? `<a href="mailto:${contact}?subject=${encodeURIComponent("UNSTANDARD " + subject)}">${subject}</a>`
    : subject;
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title} · UNSTANDARD</title><main><a href="/help?lang=${ko ? "en" : "ko"}">${ko ? "English" : "한국어"}</a>
<h1>${title}</h1>
<p>${t("USD 8.99 before tax covers 14 days from payment, including one optional guest at no extra charge. Your personal card works even if they never reply. Sharing needs both people’s consent.", "세전 미화 8.99달러를 한 번 결제하면 결제 시점부터 14일간 이용할 수 있어요. 한 명을 무료로 초대할 수 있고 상대가 답하지 않아도 개인 카드를 쓸 수 있어요. 공유에는 두 사람의 동의가 필요해요.")}</p>
<h2><a href="/recover?lang=${lang}">${t("Recover access", "접근 복구")}</a></h2>
<p>${t("Use your checkout email. Check spam and wait 15 minutes before requesting again. Recovery cannot extend expired access or restore access after a confirmed full refund. Partial refunds receive separate review. The 14-day access period does not set deletion and refund deadlines.", "결제할 때 쓴 이메일을 입력해 주세요. 메일이 없으면 스팸함을 확인하고 15분 뒤 다시 요청해 주세요. 이용 기간이 끝났거나 전액 환불이 확인된 경우에는 접근을 복구할 수 없어요. 부분 환불은 별도 검토 대상이에요. 기록 삭제 시점과 환불 기한은 14일 이용 기간과 별개예요.")}</p>
<h2>${t("Contact support", "고객 지원")}</h2>
<p>${contact ?? t("Support is unavailable in this environment. Purchases should remain disabled.", "이 환경에서는 지원 창구가 열리지 않았어요. 구매를 진행하지 마세요.")}</p>
<ul><li>${link(t("Report missing access", "접근 오류 문의"))}</li><li>${link(t("Request a refund", "환불 요청"))}</li><li>${link(t("Request data deletion", "개인정보 삭제 요청"))}</li></ul>
<p>${t("For purchase issues, write from your checkout email. Invited guests can ask about their own data without using the buyer’s email. Billing and data requests require separate identity verification. Never include card details, passwords, private answers or access links. Sending a request does not automatically issue a refund or delete data.", "결제 관련 문의는 구매 이메일에서 보내 주세요. 초대받은 분은 구매자 이메일 없이도 본인의 개인정보에 관해 문의할 수 있어요. 결제와 개인정보 요청을 처리하려면 별도 본인 확인이 필요해요. 카드 정보, 비밀번호, 개인 답변이나 접근 링크는 보내지 마세요. 문의만으로 환불이나 삭제가 자동 처리되지는 않아요.")}</p>
</main></html>`;
}
