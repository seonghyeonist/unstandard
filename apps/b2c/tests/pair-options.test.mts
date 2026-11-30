import assert from "node:assert/strict";
import { test } from "node:test";
import { commonChoices, parseChoices, proposedSlots } from "../server/pair-options.mts";

test("normalizes sets, selects only shared future choices and applies the stable top-three order", () => {
  const now = new Date("2026-11-01T04:12:00Z");
  const slots = proposedSlots(now);
  assert.equal(slots.length, 6);
  assert.ok(slots.every((slot) => +new Date(slot.endsAt) < +now + 72 * 3_600_000));
  const values = [
    {slotId: "s2", channel: "call", minutes: 5},
    {slotId: "s1", channel: "text", minutes: 5},
    {slotId: "s1", channel: "call", minutes: 15},
    {slotId: "s1", channel: "call", minutes: 5},
  ];
  const a = parseChoices([...values, values[0]], slots);
  assert.ok(a);
  assert.equal(a.length, 4);
  assert.deepEqual(commonChoices(slots, a, [...a].reverse(), now).map((x) => x.id),
    ["s1:call:5", "s1:text:5", "s1:call:15"]);
  assert.deepEqual(commonChoices(slots, a, a.slice(0, 3), new Date(slots[0].startsAt)), []);
  assert.deepEqual(commonChoices(slots, a, [], now), []);
  assert.equal(parseChoices([{slotId: "s7", channel: "call", minutes: 5}], slots), null);
});

test("UTC instants preserve local date and disambiguate a repeated DST hour", () => {
  const ny = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset",
  });
  const seoul = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short"});
  const first = new Date("2026-11-01T05:30:00Z");
  const second = new Date("2026-11-01T06:30:00Z");
  const part = (stamp: Date, field: string) => ny.formatToParts(stamp).find(({type}) => type === field)?.value;
  assert.equal(part(first, "hour"), "01");
  assert.equal(part(second, "hour"), "01");
  assert.equal(part(first, "timeZoneName"), "GMT-4");
  assert.equal(part(second, "timeZoneName"), "GMT-5");
  const beforeSpring = new Date("2026-03-08T06:59:00Z");
  const afterSpring = new Date("2026-03-08T07:00:00Z");
  assert.equal(part(beforeSpring, "hour"), "01");
  assert.equal(part(afterSpring, "hour"), "03");
  assert.notEqual(seoul.format(first), seoul.format(second));
  const midnight = new Date("2026-11-01T00:30:00Z");
  assert.equal(part(midnight, "day"), "31");
  assert.equal(part(midnight, "month"), "10");
  assert.match(seoul.format(midnight), /2026-11-01/);
});
