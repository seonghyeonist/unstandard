import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePersonalCard, parseCardInput } from "../server/personal-card.mts";

const base = {
  event: "The call ended while we disagreed.", request: "Pick a time tomorrow", concession: "Skip tonight’s call",
  locale: "en", tone: "warm", timeZone: "America/New_York", waitHours: 8, waitedMinutes: 30, stopContact: false,
} as const;

test("card output is stable in EN/KO and uses the submitted facts and elapsed hours", () => {
  const reference = new Date("2026-11-01T04:00:00Z");
  for (const locale of ["en", "ko"] as const) {
    const input = {...base, locale};
    const card = generatePersonalCard(input, reference);
    assert.deepEqual(card, generatePersonalCard(input, reference));
    assert.equal(card.deadline, "2026-11-01T12:00:00.000Z");
    assert.equal(card.observation, input.event);
    assert.equal(card.waitedMinutes, 30);
    assert.equal(new Set(Object.values(card.wording)).size, 3);
    assert.ok(card.wording.warm.includes(input.request));
  }
});

test("explicit or recognizable refusal suppresses outgoing messages in both languages", () => {
  for (const patch of [{stopContact: true}, {event: "They told me: don't text me."},
    {event: "They asked me not to contact them."},
    {locale: "ko" as const, event: "연락은 하지 말라고 했다"},
    {locale: "ko" as const, event: "상대가 더 이상 연락을 원하지 않는다고 했다"}]) {
    const card = generatePersonalCard({...base, ...patch}, new Date(0));
    assert.equal(card.stopContact, true);
    assert.ok(Object.values(card.wording).every((note) => !note.includes(base.request)));
  }
});

test("validates IANA zone, bounded inputs, tone and integer waiting time", () => {
  assert.ok(parseCardInput(base));
  for (const patch of [{timeZone: "+01:00"}, {timeZone: "Seoul"}, {waitHours: 73},
    {event: "a".repeat(501)}, {waitedMinutes: 0.5}, {tone: "aggressive"}, {stopContact: "false"}]) {
    assert.equal(parseCardInput({...base, ...patch}), null);
  }
});


test("a scheduling conflict still leaves a draft in both languages", () => {
  for (const input of [base, {...base, locale: "ko" as const, event: "오늘은 통화가 어렵다고 했다"}]) {
    assert.equal(generatePersonalCard(input, new Date(0)).stopContact, false);
  }
});
