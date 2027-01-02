import type {AgeAdmission} from "./age-admission.mts";
import { personalCardMaxAttempts } from "./personal-card-worker.mts";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "../db/client.mts";
import { cards, invites, jobs, members, orders, rooms, rounds, sessions } from "../db/schema.mts";
import { digestToken, entitlementExpiresAt, issueSession } from "./session.mts";

import type { FunnelEvent } from "./funnel.mts";
import { accessPair, startPairRound, type PairOperation } from "./pair-repository.mts";
import type { CardInput } from "./personal-card.mts";
import { accessAi, type AiOperation } from "./ai-jobs.mts";

type Operation =
  | PairOperation
  | AiOperation
  | {type: "room"; roomId: string}
  | {type: "card"}
  | {type: "card_input"; input: CardInput}
  | {type: "invite"}
  | {type: "locale"; roomId: string; revision: number; locale: "en" | "ko"};

export function createRepository(db: Database, clock = () => new Date()) {
  return {
    async claimInvite(token: string, locale: "en" | "ko", timeZone: string, age?: AgeAdmission, proof?: string | null) {
      const unavailable = Error("invite_unavailable");
      return db.transaction(async (tx) => {
        const digest = digestToken(token);
        const [candidate] = await tx.select({roomId: rooms.id, orderId: orders.id})
          .from(invites).innerJoin(rooms, eq(invites.roomId, rooms.id)).innerJoin(orders, eq(rooms.orderId, orders.id))
          .where(eq(invites.digest, digest));
        if (!candidate) return null;
        const [order] = await tx.select().from(orders).where(eq(orders.id, candidate.orderId)).for("update");
        if (!order || order.state !== "paid" || !order.paidAt) return null;
        const [room] = await tx.select().from(rooms).where(eq(rooms.id, candidate.roomId)).for("update");
        const now = clock();
        if (!room || room.revokedAt || room.pairStoppedAt || entitlementExpiresAt(order.paidAt, room.expiresAt) <= now) return null;
        if (age && (!proof || proof === order.purchaseDigest || !await age.consume(tx, "partner", proof, digest))) return null;
        const [used] = await tx.update(invites).set({usedAt: now}).where(and(eq(invites.digest, digest),
          isNull(invites.revokedAt), isNull(invites.usedAt), gt(invites.expiresAt, now))).returning({roomId: invites.roomId});
        if (!used) throw unavailable;
        const [partner] = await tx.insert(members).values({roomId: room.id, role: "partner", locale, timeZone})
          .onConflictDoNothing().returning({id: members.id});
        if (!partner) throw unavailable;
        return {cookie: await issueSession(tx, partner.id, clock), roomId: room.id};
      }).catch((error:unknown)=>{
        if (error === unavailable) return null;
        throw error;
      });
    },
    async access(digest: string, operation: Operation) {
      return db.transaction(async (tx) => {
        const lock = ["card", "room", "pair_status", "ai_status"].includes(operation.type) ? "share" : "update";
        // Take the order lock first, as claim, refunds, workers and retention do.
        const [scope] = await tx.select({orderId: rooms.orderId}).from(sessions)
          .innerJoin(members, eq(sessions.memberId, members.id))
          .innerJoin(rooms, eq(members.roomId, rooms.id))
          .where(eq(sessions.digest, digest));
        if (!scope) return {status: 401, body: {error: "unauthenticated"}};
        await tx.select({id: orders.id}).from(orders).where(eq(orders.id, scope.orderId)).for(lock);
        const [owner] = await tx.select({
          roomId: rooms.id,
          orderId: orders.id,
          roomExpiresAt: rooms.expiresAt,
          roomRevokedAt: rooms.revokedAt,
          pairStoppedAt: rooms.pairStoppedAt,
          state: orders.state,
          paidAt: orders.paidAt,
          memberId: members.id,
          memberRevokedAt: members.revokedAt,
          role: members.role,
          locale: members.locale,
          revision: members.revision,
          timeZone: members.timeZone,
          sessionExpiresAt: sessions.expiresAt,
          sessionRevokedAt: sessions.revokedAt,
        }).from(sessions)
          .innerJoin(members, eq(sessions.memberId, members.id))
          .innerJoin(rooms, eq(members.roomId, rooms.id))
          .innerJoin(orders, eq(rooms.orderId, orders.id))
          .where(and(eq(sessions.digest, digest), eq(orders.id, scope.orderId)))
          .for(lock);

        const now = clock();
        if (!owner || owner.sessionRevokedAt || owner.sessionExpiresAt <= now || owner.memberRevokedAt) {
          return {status: 401, body: {error: "unauthenticated"}};
        }
        if ("roomId" in operation && operation.roomId !== owner.roomId) {
          return {status: 404, body: {error: "not_found"}};
        }
        if (owner.roomRevokedAt || owner.state !== "paid" || !owner.paidAt) {
          return {status: 410, body: {error: "inactive_room"}};
        }
        const expiresAt = entitlementExpiresAt(owner.paidAt, owner.roomExpiresAt);
        if (expiresAt <= now) return {status: 410, body: {error: "inactive_room"}};
        if (operation.type === "ai_status" || operation.type === "ai_request") {
          if (owner.role !== "buyer") return {status: 403, body: {error: "buyer_required"}};
          return accessAi(tx, owner, operation, now, expiresAt);
        }
        if (operation.type === "invite") {
          if (owner.pairStoppedAt) return {status: 410, body: {error: "pair_closed"}};
          if (owner.role !== "buyer") return {status: 403, body: {error: "buyer_required"}};
          const [card] = await tx.select({payload: cards.payload}).from(cards).where(and(eq(cards.roomId, owner.roomId),
            eq(cards.kind, "personal"), eq(cards.ownerMemberId, owner.memberId))).orderBy(desc(cards.revision)).limit(1);
          if (card?.payload.templateVersion !== 1 || card.payload.stopContact !== false) {
            return {status: 409, body: {error: "invite_unavailable"}};
          }
          const [partner] = await tx.select({id: members.id}).from(members)
            .where(and(eq(members.roomId, owner.roomId), eq(members.role, "partner")));
          if (partner) return {status: 409, body: {error: "already_joined"}};
          const [round] = await tx.select({id: rounds.id}).from(rounds).where(eq(rounds.roomId, owner.roomId)).limit(1);
          if (!round) {
            const started = await startPairRound(tx, owner.roomId, 1, now, expiresAt);
            if (started.status !== 201) return started;
          }
          await tx.update(invites).set({revokedAt: now}).where(and(eq(invites.roomId, owner.roomId),
            isNull(invites.usedAt), isNull(invites.revokedAt)));
          const token = randomBytes(32).toString("base64url");
          await tx.insert(invites).values({digest: digestToken(token), roomId: owner.roomId, expiresAt});
          return {status: 201, body: {url: "/invite#token=" + token}};
        }
        if (operation.type === "card_input") {
          if (owner.role !== "buyer") return {status: 403, body: {error: "buyer_required"}};
          const [queued] = await tx.update(jobs)
            .set({payload: {input: operation.input, referenceTime: now.toISOString()}})
            .where(and(eq(jobs.orderId, owner.orderId), eq(jobs.kind, "personal_card"),
              eq(jobs.revision, 0), isNull(jobs.payload), isNull(jobs.finishedAt)))
            .returning({id: jobs.id});
          if (queued) {
            await tx.update(members).set({timeZone: operation.input.timeZone}).where(eq(members.id, owner.memberId));
          }
          return queued ? {status: 202, queuedOrderId: owner.orderId, body: {state: "pending"}} : {status: 409, body: {error: "already_submitted"}};
        }
        if (operation.type === "card") {
          const [card] = await tx.select({revision: cards.revision, payload: cards.payload}).from(cards)
            .where(and(eq(cards.roomId, owner.roomId), eq(cards.kind, "personal"), eq(cards.ownerMemberId, owner.memberId)))
            .orderBy(desc(cards.revision)).limit(1);
          if (card) return {status: 200, body: {...card, ...(owner.pairStoppedAt ? {sharedClosed: true} : {})},
            funnel: {event: "solo_view" as const, key: owner.roomId}};
          const [job] = owner.role === "buyer" ? await tx.select({attempts: jobs.attempts,
            leaseUntil: jobs.leaseUntil, finishedAt: jobs.finishedAt, payload: jobs.payload})
            .from(jobs).where(and(eq(jobs.orderId, owner.orderId), eq(jobs.kind, "personal_card"), eq(jobs.revision, 0))) : [];
          if (!job) return {status: 202, body: {state: "pending"}};
          const state = job.finishedAt || (job.attempts >= personalCardMaxAttempts && job.leaseUntil && job.leaseUntil <= now) ? "failed" :
            job.payload ? "pending" : "input_required";
          return {status: 202, body: {state}};
        }

        if (operation.type !== "room" && operation.type !== "locale") {
          const result = await accessPair(tx, owner, operation, now, expiresAt);
          if (result.status !== 200) return result;
          const event: FunnelEvent | null = operation.type === "pair_submit" ? "pair_submit" :
            operation.type === "pair_accept" ? "agreement" :
            operation.type === "pair_checkin" && !operation.stopContact ? "checkin" : null;
          return event ? {...result, funnel: {event, key: owner.roomId}} : result;
        }

        const room = {
          id: owner.roomId,
          expiresAt,
          member: {role: owner.role, locale: owner.locale, revision: owner.revision},
        };
        if (operation.type === "room") return {status: 200, body: room};

        const nextRevision = operation.revision + 1;
        const [updated] = await tx.update(members).set({locale: operation.locale, revision: nextRevision})
          .where(and(eq(members.roomId, owner.roomId), eq(members.id, owner.memberId), eq(members.revision, operation.revision)))
          .returning({revision: members.revision});
        if (!updated) return {status: 409, body: {error: "stale_revision"}};
        return {status: 200, body: {...room, member: {...room.member, locale: operation.locale, revision: updated.revision}}};
      });
    },
  };
}

export type Repository = ReturnType<typeof createRepository>;
