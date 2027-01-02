import assert from "node:assert/strict";
import test from "node:test";
import {merchantReview, reviewInquiry} from "../server/merchant-review.mts";

test("review separates buyer billing from guest data inquiries without collecting personal data", () => {
  for (const ko of [true, false]) {
    const html = merchantReview(ko, "review@example.invalid");
    assert.match(html, /8\.99/);
    assert.match(html, /14 days|14일/);
    assert.match(html, ko ? /구매자 이메일 없이/ : /without the buyer’s email/);
    assert.match(html, ko ? /모두 성인/ : /adult buyers and adult guests/);
    assert.match(html, ko ? /판매 중지/ : /Sales closed/);
    assert.equal(new Set(html.match(/mailto:review@example\.invalid\?subject=[^"]+/g) ?? []).size, 2);
    assert.doesNotMatch(html, /<(input|script|form)|href="\/checkout|api\/b2c/);
    assert.doesNotMatch(merchantReview(ko, 'x@example.test"><img>'), /mailto:|<img>/);
    assert.doesNotMatch(merchantReview(ko), /mailto:/);
  }
});

test("synthetic inquiry triage denies cross-member requests and partner billing", () => {
  const buyer = {role: "buyer", memberId: "b"} as const;
  const guest = {role: "partner", memberId: "g"} as const;
  for (const purpose of ["access", "delete"] as const) {
    assert.equal(reviewInquiry(buyer, "b", purpose), "privacy_review");
    assert.equal(reviewInquiry(guest, "g", purpose), "privacy_review");
    assert.equal(reviewInquiry(buyer, "g", purpose), "deny");
    assert.equal(reviewInquiry(guest, "b", purpose), "deny");
    assert.equal(reviewInquiry(null, "g", purpose), "deny");
  }
  assert.equal(reviewInquiry(guest, "b", "billing"), "deny");
  assert.equal(reviewInquiry(guest, "g", "billing"), "deny");
  assert.equal(reviewInquiry(buyer, "g", "billing"), "deny");
  assert.equal(reviewInquiry(buyer, "b", "billing"), "billing_review");
});
