import { and, desc, eq } from "drizzle-orm";
import type { Transaction } from "../db/client.mts";
import { cards, checkins, members, rooms, rounds, submissions, votes } from "../db/schema.mts";
import { commonChoices, parseChoices, proposedSlots } from "./pair-options.mts";

export type PairOperation =
  | {type: "pair_status"}
  | {type: "pair_start"; revision: number}
  | {type: "pair_submit"; revision: number; choices: unknown}
  | {type: "pair_accept"; revision: number; candidateId: string}
  | {type: "pair_withdraw"; revision: number}
  | {type: "pair_checkin"; revision: number; response: "kept" | "adjust" | "skip"; stopContact: boolean};

const stale = () => ({status: 409, body: {error: "stale_revision"}});

export async function startPairRound(tx: Transaction, roomId: string, version: number, now: Date, expiresAt: Date) {
  const slots = proposedSlots(now).filter((slot) => Date.parse(slot.endsAt) <= +expiresAt);
  if (!slots.length) return {status: 409, body: {error: "no_slots_before_expiry"}};
  const [created] = await tx.insert(rounds).values({roomId, version, slots,
    deadline: new Date(Math.min(+expiresAt, +now + 72 * 3_600_000))}).returning({version: rounds.version});
  return {status: 201, body: {revision: created.version}};
}

export async function accessPair(tx: Transaction, owner: {roomId: string; memberId: string; timeZone: string; pairStoppedAt: Date | null},
  operation: PairOperation, now: Date, expiresAt: Date) {
  if (owner.pairStoppedAt) return {status: 410, body: {error: "pair_closed"}};
  const [round] = await tx.select().from(rounds).where(eq(rounds.roomId, owner.roomId)).orderBy(desc(rounds.version)).limit(1);
  const version = round?.version ?? 0;
  if (operation.type !== "pair_status" && operation.revision !== version) return stale();
  const empty = {status: 200, body: {revision: 0, timeZone: owner.timeZone, slots: [], candidates: [], state: "no_round"}};
  if (operation.type === "pair_start" && !round) {
    return startPairRound(tx, owner.roomId, 1, now, expiresAt);
  }
  if (!round) return operation.type === "pair_status" ? empty : stale();

  const roundScope = eq(rounds.id, round.id);
  const scope = {roomId: owner.roomId, roundId: round.id};
  const [agreement] = await tx.select({payload: cards.payload}).from(cards).where(
    and(eq(cards.roundId, round.id), eq(cards.kind, "shared"), eq(cards.revision, version)));
  const entries = await tx.select().from(submissions).where(eq(submissions.roundId, round.id));
  const own = entries.find((item) => item.memberId === owner.memberId);
  const other = entries.find((item) => item.memberId !== owner.memberId);
  const candidates = own && other ? commonChoices(round.slots, own.tuples, other.tuples, now) : [];
  const [ownVote] = await tx.select({candidateId: votes.candidateId}).from(votes).where(
    and(eq(votes.roundId, round.id), eq(votes.memberId, owner.memberId), eq(votes.revision, version)));
  const state = agreement ? "agreed" : +round.deadline <= +now || (own && other && !candidates.length) ? "new_round" :
    own && other ? "choose" : own ? "waiting" : "submit";
  const agreedAt = agreement?.payload.agreedAt;
  const opensAt = typeof agreedAt === "string" ? Date.parse(agreedAt) + 72 * 3_600_000 : NaN;
  const ready = Number.isFinite(opensAt) && +now >= opensAt;
  const responses = ready ? await tx.select({memberId: checkins.memberId, response: checkins.response}).from(checkins)
    .where(and(eq(checkins.roundId, round.id), eq(checkins.revision, version))) : [];
  const [participant] = agreement && other && operation.type === "pair_status" ? await tx.select({timeZone: members.timeZone})
    .from(members).where(and(eq(members.roomId, owner.roomId), eq(members.id, other.memberId))) : [];
  if (operation.type === "pair_status") return {status: 200, body: {
    revision: version, timeZone: owner.timeZone, slots: round.slots, candidates, state,
    serverNow: now.toISOString(), sealed: Boolean(own && other), ownChoices: own?.tuples ?? [], ownVote: ownVote?.candidateId ?? null, agreement: agreement ? {...agreement.payload, partnerTimeZone: participant?.timeZone} : null,
    checkin: agreement ? {opensAt: new Date(opensAt).toISOString(), ready,
      own: responses.find((row) => row.memberId === owner.memberId)?.response ?? null,
      joint: responses.length === 2 ? {
        own: responses.find((row) => row.memberId === owner.memberId)?.response,
        partner: responses.find((row) => row.memberId !== owner.memberId)?.response,
      } : null} : null,
  }};
  const advance = async () => {
    await tx.update(rounds).set({version: version + 1}).where(roundScope);
    return {status: 200, body: {revision: version + 1}};
  };
  if (operation.type === "pair_start") {
    if (state !== "new_round") return {status: 409, body: {error: "round_active"}};
    return startPairRound(tx, owner.roomId, version + 1, now, expiresAt);
  }
  if (operation.type === "pair_checkin") {
    if (!agreement || (!ready && !operation.stopContact)) return {status: 409, body: {error: "checkin_unavailable"}};
    if (operation.stopContact) {
      return closeSharedRoom();
    }
    const [saved] = await tx.insert(checkins).values({...scope, memberId: owner.memberId, revision: version,
      response: operation.response, submittedAt: now}).onConflictDoNothing().returning();
    const ownResponse = responses.find((row) => row.memberId === owner.memberId)?.response;
    return saved || ownResponse === operation.response ? {status: 200, body: {state: "recorded"}} :
      {status: 409, body: {error: "already_recorded"}};
  }
  if (operation.type === "pair_withdraw") {
    if (!agreement && !ownVote) return {status: 409, body: {error: "nothing_to_withdraw"}};
    if (agreement) return closeSharedRoom();
    await tx.delete(votes).where(eq(votes.roundId, round.id));
    return advance();
  }
  if (agreement || +round.deadline <= +now) return {status: 409, body: {error: "round_closed"}};
  if (operation.type === "pair_submit") {
    const tuples = parseChoices(operation.choices, round.slots.filter((slot) => Date.parse(slot.startsAt) > +now));
    if (!tuples) return {status: 422, body: {error: "invalid_choices"}};
    if (own && JSON.stringify(own.tuples) === JSON.stringify(tuples)) return {status: 200, body: {revision: version}};
    if (own && other) return {status: 409, body: {error: "submissions_sealed"}};
    await tx.insert(submissions).values({...scope, memberId: owner.memberId, tuples, shareVersion: version + 1})
      .onConflictDoUpdate({target: [submissions.roundId, submissions.memberId], set: {tuples, shareVersion: version + 1}});
    await tx.delete(votes).where(eq(votes.roundId, round.id));
    return advance();
  }

  const candidate = candidates.find((item) => item.id === operation.candidateId);
  if (!candidate) return {status: 422, body: {error: "invalid_candidate"}};
  await tx.insert(votes).values({...scope, memberId: owner.memberId, candidateId: candidate.id, revision: version, acceptedAt: now})
    .onConflictDoUpdate({target: [votes.roundId, votes.memberId], set: {candidateId: candidate.id, revision: version, acceptedAt: now}});
  const matching = await tx.select({memberId: votes.memberId}).from(votes).where(and(eq(votes.roundId, round.id),
    eq(votes.revision, version), eq(votes.candidateId, candidate.id)));
  if (matching.length !== 2) return {status: 202, body: {state: "awaiting_acceptance"}};
  const slot = round.slots.find((item) => item.id === candidate.slotId);
  await tx.insert(cards).values({...scope, kind: "shared", revision: version,
    payload: {candidate, slot, agreedAt: now.toISOString()}}).onConflictDoNothing();
  return {status: 200, body: {state: "agreed"}};

  async function closeSharedRoom() {
    await tx.update(rooms).set({pairStoppedAt: now}).where(eq(rooms.id, owner.roomId));
    await tx.delete(cards).where(and(eq(cards.roundId, scope.roundId), eq(cards.kind, "shared")));
    await tx.delete(votes).where(eq(votes.roundId, scope.roundId));
    await tx.delete(checkins).where(eq(checkins.roundId, scope.roundId));
    return {status: 200, body: {state: "closed"}};
  }
}
