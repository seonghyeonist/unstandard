import assert from "node:assert/strict";
import test from "node:test";
import {renderHelp} from "../server/support.mts";

test("guest privacy inquiries do not require the buyer's checkout mailbox in either language", () => {
  for (const ko of [true, false]) {
    const page = renderHelp(ko, "support@example.invalid");
    assert.match(page, ko ? /구매자 이메일 없이도 본인의 개인정보/ : /own data without using the buyer’s email/);
    assert.match(page, ko ? /결제 관련 문의는 구매 이메일/ : /purchase issues, write from your checkout email/);
    assert.match(page, ko ? /개인 답변이나 접근 링크/ : /private answers or access links/);
    assert.match(page, ko ? /자동 처리되지는 않아요/ : /does not automatically/);
    assert.equal(page.match(/mailto:support@example\.invalid\?subject=/g)?.length, 3);
    assert.doesNotMatch(renderHelp(ko), /mailto:/);
  }
});

test("help distinguishes full revocation from partial review and requires verification", () => {
  for (const ko of [true, false]) {
    const page = renderHelp(ko, "support@example.invalid");
    assert.match(page, ko ? /전액 환불/ : /full refund/);
    assert.match(page, ko ? /부분 환불은 별도 검토/ : /Partial refunds receive separate review/);
    assert.match(page, ko ? /별도 본인 확인/ : /separate identity verification/);
    assert.match(page, ko ? /삭제 시점과 환불 기한/ : /deletion and refund deadlines/);
  }
});
