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
    timeZone: "America/New_York", dateStyle: "short", timeStyle: "short",
  });
  const seoul = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short"});
  const first = new Date("2026-11-01T05:30:00Z");
  const second = new Date("2026-11-01T06:30:00Z");
  assert.equal(ny.format(first), ny.format(second));
  assert.notEqual(seoul.format(first), seoul.format(second));
  const midnight = new Date("2026-11-01T00:30:00Z");
  assert.match(ny.format(midnight), /2026-10-31/);
  assert.match(seoul.format(midnight), /2026-11-01/);
});
