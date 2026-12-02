import { and, eq, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.mts";
import { aiReports, aiReservations, jobs, members, orders, rooms } from "../db/schema.mts";
import type { AiLeaseStore } from "./ai-worker.mts";
import { entitlementExpiresAt } from "./session.mts";

async function activeLease(tx: Transaction, jobId: string, attempt: number, clock: () => Date) {
  const [hint] = await tx.select({orderId: jobs.orderId}).from(jobs).where(eq(jobs.id, jobId));
  if (!hint) return null;
  const [order] = await tx.select({state: orders.state, paidAt: orders.paidAt})
    .from(orders).where(eq(orders.id, hint.orderId)).for("update");
  if (!order || order.state !== "paid" || !order.paidAt) return null;
  const [owner] = await tx.select({
    roomId: rooms.id, memberId: members.id, expiresAt: rooms.expiresAt, revokedAt: rooms.revokedAt,
    memberRevokedAt: members.revokedAt, pairStoppedAt: rooms.pairStoppedAt,
  }).from(rooms).innerJoin(members, and(eq(members.roomId, rooms.id), eq(members.role, "buyer")))
    .where(eq(rooms.orderId, hint.orderId)).for("update");
  if (!owner || owner.revokedAt || owner.memberRevokedAt || owner.pairStoppedAt) return null;
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for("update");
  if (!job || job.kind !== "ai_report" || job.attempts !== attempt || job.finishedAt || !job.leaseUntil ||
      typeof job.payload?.reportId !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(job.payload.reportId)) return null;
  const [report] = await tx.select().from(aiReports).where(and(eq(aiReports.id, job.payload.reportId),
    eq(aiReports.orderId, hint.orderId), eq(aiReports.roomId, owner.roomId), eq(aiReports.memberId, owner.memberId),
    eq(aiReports.revision, job.revision))).for("update");
  const now = clock();
  if (!report || report.finishedAt || report.consentVersion !== "ai-v1" || report.consentAt > now ||
      report.expiresAt <= now || job.leaseUntil <= now || entitlementExpiresAt(order.paidAt, owner.expiresAt) <= now) return null;
  return {report, now};
}

export function createAiLeaseStore(db: Database, config: {monthlyCents: number; requestCapCents: number},
  clock = () => new Date()): AiLeaseStore {
  if (![config.monthlyCents, config.requestCapCents].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000)) {
    throw new Error("invalid_ai_budget");
  }
  return {
    async reserve(jobId, attempt) {
      if (config.requestCapCents === 0 || config.monthlyCents < config.requestCapCents) return "budget";
      return db.transaction(async (tx) => {
        const current = await activeLease(tx, jobId, attempt, clock);
        if (!current) return "inactive";
        const period = current.now.toISOString().slice(0, 7);
        const scope = eq(aiReservations.period, period);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"b2c-ai-budget:" + period}))`);
        const reservation = and(eq(aiReservations.jobId, jobId), eq(aiReservations.attempt, attempt));
        if ((await tx.select({jobId: aiReservations.jobId}).from(aiReservations).where(reservation)).length) return "duplicate";
        const [total] = await tx.select({cents: sql<string>`coalesce(sum(${aiReservations.capCents}), 0)`})
          .from(aiReservations).where(scope);
        if (Number(total.cents) + config.requestCapCents > config.monthlyCents) return "budget";
        await tx.insert(aiReservations).values({jobId, attempt, period, capCents: config.requestCapCents});
        return "reserved";
      });
    },
    async store(jobId, attempt, output) {
      return db.transaction(async (tx) => {
        const current = await activeLease(tx, jobId, attempt, clock);
        if (!current) return false;
        const [reservation] = await tx.select({jobId: aiReservations.jobId}).from(aiReservations)
          .where(and(eq(aiReservations.jobId, jobId), eq(aiReservations.attempt, attempt)));
        if (!reservation) return false;
        await tx.update(aiReports).set({output, finishedAt: current.now}).where(eq(aiReports.id, current.report.id));
        await tx.update(jobs).set({finishedAt: current.now, leaseUntil: null, payload: null}).where(eq(jobs.id, jobId));
        return true;
      });
    },
  };
}
