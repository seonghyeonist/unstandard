# V25 · 판매자 심사 내부 검토표 / Internal merchant review

2026-12-27 KST · [상품·약관 초안 / Draft](V7_MERCHANT.md) · [검토 환경 / Review mode](V13_MERCHANT.md)

**판매 중지 / Sales closed.** 한국은 후보국이며 승인된 시장은 없다. 아래 법령은 적용 검토용이다. 사업자별 의무와 실제 정책은 미확정이다. Korea is a candidate only. Market eligibility, legal applicability and operating policies remain open. No registration, KYC, payout setup, review submission, publication or Live action in V25.

## 상품 및 접근권 / Offer and access

| 확인 항목 / Check | 한국어 | English |
| --- | --- | --- |
| 상품 / Product | 다툰 뒤 대화를 재개할 시점을 정하는 규칙 기반 웹 도구. 무료 6문항, 세전 USD 8.99 단건, 결제 시점부터 14일, 갱신 없음. 구매자 1명과 지인 1명. | Six free questions and a rules-based conversation card for reconnecting after a disagreement. USD 8.99 once before tax, 14 days from payment, no renewal. One buyer and one optional guest at no extra charge. |
| 자격 / Eligibility | [Polar 정책](https://polar.sh/legal/acceptable-use-policy)은 미성년자가 사용하는 서비스까지 금지한다. [민법 제4조](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029560047)상 성년은 19세다. 무료·구매·초대 양측의 자격 확인이 미구현이다. | No age verification. Check market and adult eligibility for each actor before entry. Locale, a consent flag and an invite are insufficient. No matching, public discovery, AI companion or therapy. |
| 접근 / Routes | server/http.mts는 미승인 Live 무료 진입·주문·초대 발급·수락을 거절한다. 기존 주문 인수·복구·서명 웹훅 경로는 유지한다. | tests/merchant-http.test.mts checks closed entry and routing to existing handlers. The mock handler alone cannot prove delivery, signatures or refunds. |
| 환불 / Refund | server/payments.mts는 승인된 전액 환불이나 해당 분쟁 시 방과 복구 권한을 철회한다. 부분 환불만으로 철회하지 않는다. | A full approved refund ends both participants’ access. A partial refund alone flags review. See tests/payment.integration.mts. The bilingual help page now distinguishes these cases. |
| 문의 / Support | server/merchant-review.mts의 reviewInquiry는 모의 판정이다. server/support.mts의 이메일 링크는 문의만 작성한다. 결제 문의는 구매자만, 열람·삭제는 각자 본인 기록만 별도 확인한다. | Contact links provide no authorization. Verify buyer identity for billing and each participant separately for their own privacy request. Guests need no buyer mailbox. No automated disclosure, deletion or refund. |

## 개인정보 처리 검토 / Data inventory

경로는 apps/b2c 기준이다. 근거는 후보이며 운영 승인 전 각 당사자와 처리 목적별로 검토한다. Paths are relative to apps/b2c. Proposed grounds require review for each participant and purpose.

| 목적·항목 / Purpose and fields | 접근·근거 후보 / Access and potential basis | 보존·파기 / Retention and disposal |
| --- | --- | --- |
| 무료 선택과 결과 / Free responses and results · src/client.mjs | 페이지 내 이용자 처리 / Local interaction | 페이지 처리와 별도로 호스팅 로그·쿠키 확인 / Check host logs and cookies separately. |
| 결제·복구 / Order ID, status, payment time, customer ID, email digest, delivery address, token digest · db/schema.mts, server/payments.mts | 구매자 계약 이행 필요성, 결제·메일 처리 주체 구분 / Contract necessity for buyer. Identify recipient roles and limit mail access. | 복구 토큰은 단회·만료 검증 후 별도 정리. 주문 기록은 분리 검토 / Single-use recovery with expiry checks. Separate transaction retention. |
| 카드·공동 합의 / Session and invite digests, choices, time zones, joint option and check-ins · server/session.mts, server/pair-repository.mts | 본인 세션과 공동 화면 범위 구분. 초대 상대의 독립 근거·상호 공개 동의 검토 / Separate private and shared views. Review guest basis and disclosure consent independently. | 만료·철회 등 정리 대상은 삭제 원장 기록 후 방·복구 토큰 삭제와 작업 데이터 정리. 실제 복원 후 재삭제 미검증 / server/relationship-retention.mts logs eligible IDs before erasure. Remote restore and replay remain unverified. |
| 지원·분쟁 / Case type, contact and minimal proof · server/support.mts | 확인된 본인, 담당자 한정. 법정 의무·요청 처리 근거 검토 / Restrict to verified requester and assigned staff. Check legal duties and request basis. | 일반 문의·법정 보관 대상 분류 후 불필요 자료 파기. 담당자·기간 미승인 / Separate statutory records and erase unnecessary evidence. Ownership and schedule pending. |

- [개인정보 보호법 제15조](https://www.law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1034516315) · [제21조](https://www.law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1030697055) · [제28조의8](https://law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029331979) · [제30조](https://www.law.go.kr/lsLinkCommonInfo.do?lsJoLnkSeq=1006185717). 목적 달성 후 불필요한 자료는 지체 없이 복구할 수 없게 파기하고 법정 보존 자료는 분리하는 방안을 검증한다. Confirm processing grounds, separate mandatory archives, verify irreversible erasure, document recipients, countries, timing, safeguards and grounds for overseas processing before publishing a notice.
- [전자상거래법 시행령 제6조](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?lsJoLnkSeq=1018638379). 적용 시 표시·광고 6개월, 계약·철회와 결제·공급 각 5년, 불만·분쟁 3년. If applicable, retain advertising for six months, contract/withdrawal and payment/supply records for five years, complaints/disputes for three years. Confirm responsibilities with Polar. These periods do not justify retaining private answers.

## 심사 전 결정 세 가지 / Three decisions before submission

1. **시장·자격 / Market and eligibility.** 한국 한정 검토 또는 계속 보류. 사업자 표시·신고, 각 역할의 최소정보 성년 확인과 직접 API 거절 시험 필요. Decide whether to pursue Korea only or stay closed. Resolve operator disclosures, registration duties and role-bound age checks before admission.
2. **고지·환불 / Notices and refunds.** [전자상거래법 제17조](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1022341869)와 [제18조](https://www.law.go.kr/법령/전자상거래법/제18조) 적용 시 일반 철회 7일의 기산점, 공급 개시·가분성, 제한 표시와 시험 제공, 설명 불일치 및 환급 기산일을 검토한다. Review the general seven-day withdrawal window and its trigger, supply exceptions, trial disclosures, nonconformity and applicable three-business-day reimbursement rule. Approve privacy, backup and retention schedules independently. [Polar §§6.2, 10](https://polar.sh/legal/master-services-terms)의 단건 10일은 조건부 재량이다. Polar’s discretionary ten-day clause and the 14-day access term do not determine statutory rights.
3. **지원·제출 / Support and submission.** 인증된 주소와 주·예비 담당자를 정한다. [지원 대화](https://polar.sh/docs/merchant-of-record/account-reviews) 회신 48시간과 계약상 거래 지원 자료 제공 72시간을 구별한다. Verify support contact, primary and backup owners, 48-hour thread responses and 72-hour transactional assistance. [Polar checklist](https://polar.sh/docs/merchant-of-record/review-checklist) requires an active catalog item, description of at least 30 characters, checkout integration, verified support email, a public HTTPS site responding successfully within five seconds, owner identity and payout readiness. The API path recommends webhooks and this app relies on signed events. 보호된 KO/EN 검토 페이지는 공개 소개 페이지 요건을 충족하지 않는다. Keep the protected preview private. Obtain separate approval before submission.
