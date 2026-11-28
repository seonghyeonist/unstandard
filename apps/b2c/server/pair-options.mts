import type { Choice, Slot } from "../db/schema.mts";

const hour = 3_600_000;
const channels = ["call", "text"] as const;
const lengths = [5, 15, 30] as const;
export const choiceId = ({slotId, channel, minutes}: Choice) => `${slotId}:${channel}:${minutes}`;

export function proposedSlots(now: Date): Slot[] {
  const first = Math.ceil((+now + hour) / hour) * hour;
  return Array.from({length: 6}, (_, index) => {
    const start = first + index * 8 * hour;
    return {id: `s${index + 1}`, startsAt: new Date(start).toISOString(), endsAt: new Date(start + hour).toISOString()};
  });
}

export function parseChoices(value: unknown, slots: Slot[]): Choice[] | null {
  if (!Array.isArray(value) || value.length > 36) return null;
  const valid = new Map(slots.map((slot) => [slot.id, (Date.parse(slot.endsAt) - Date.parse(slot.startsAt)) / 60_000]));
  const unique = new Map<string, Choice>();
  for (const entry of value) {
    const {slotId, channel, minutes} = (entry ?? {}) as Choice;
    if (!channels.includes(channel) || !lengths.includes(minutes) || (valid.get(slotId) ?? 0) < minutes) return null;
    const choice = {slotId, channel, minutes};
    unique.set(choiceId(choice), choice);
  }
  return [...unique.values()].sort((a, b) => choiceId(a).localeCompare(choiceId(b), "en"));
}

export function commonChoices(slots: Slot[], a: Choice[], b: Choice[], now: Date) {
  const times = new Map(slots.map((slot) => [slot.id, Date.parse(slot.startsAt)]));
  const other = new Set(b.map(choiceId));
  return a.filter((c) => (times.get(c.slotId) ?? -Infinity) > +now && other.has(choiceId(c)))
    .sort((x, y) => times.get(x.slotId)! - times.get(y.slotId)! || x.minutes - y.minutes ||
      channels.indexOf(x.channel) - channels.indexOf(y.channel) || x.slotId.localeCompare(y.slotId, "en"))
    .slice(0, 3).map((choice) => ({...choice, id: choiceId(choice)}));
}
