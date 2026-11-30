import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.mts";
import { aiReports, cards, jobs } from "../db/schema.mts";
import { aiModels, aiPrompt, aiSchema, parseAiInput } from "./ai-contract.mts";
import { createAiLeaseStore } from "./ai-lease-store.mts";
import type { AiProvider } from "./ai-provider.mts";
import { processAiLease } from "./ai-worker.mts";
import { digestToken } from "./session.mts";

const goals = {
  schedule: {en: "Find a time to talk", ko: "대화할 시간 정하기"},
  give_space: {en: "Give each other space", ko: "서로에게 여유 주기"},
} as const;
type Goal = keyof typeof goals;
export type AiOperation = {type: "ai_status"} | {type: "ai_request"; goal: Goal};
export const isAiGoal = (value: unknown): value is Goal => value === "schedule" || value === "give_space";

type Owner = {orderId: string; roomId: string; memberId: string; pairStoppedAt: Date | null};
export async function accessAi(tx: Transaction, owner: Owner, operation: AiOperation, now: Date, expiresAt: Date) {
  if (owner.pairStoppedAt) return {status: 410, body: {error: "ai_access_ended"}};
  const scope = and(eq(aiReports.orderId, owner.orderId), eq(aiReports.roomId, owner.roomId),
    eq(aiReports.memberId, owner.memberId), eq(aiReports.revision, 0));
  const [report] = await tx.select().from(aiReports).where(scope);
  if (operation.type === "ai_status") {
    if (!report || report.expiresAt <= now) return {status: 404, body: {error: "ai_report_unavailable"}};
    if (report.output) return {status: 200, body: {state: "ready", report: report.output}};
    const [job] = await tx.select({finishedAt: jobs.finishedAt}).from(jobs)
      .where(and(eq(jobs.orderId, owner.orderId), eq(jobs.kind, "ai_report"), eq(jobs.revision, 0)));
    return job && !job.finishedAt ? {status: 202, body: {state: "pending"}} : {status: 200, body: {state: "unavailable"}};
  }
  const [card] = await tx.select({payload: cards.payload}).from(cards).where(and(eq(cards.roomId, owner.roomId),
    eq(cards.kind, "personal"), eq(cards.ownerMemberId, owner.memberId), eq(cards.revision, 0)));
  const {locale, tone, stopContact} = card?.payload ?? {};
  if (stopContact !== false || (locale !== "en" && locale !== "ko") ||
      (tone !== "light" && tone !== "firm" && tone !== "warm")) {
    return {status: 409, body: {error: "ai_report_unavailable"}};
  }
  const facts = {
    eventType: locale === "ko" ? "갈등 후 대화가 멈췄어요" : "A conversation paused after a disagreement",
    goal: goals[operation.goal][locale], tone, stopContact,
  };
  const requestHash = digestToken(JSON.stringify({locale, facts}));
  if (report) return report.requestHash === requestHash ? {status: 202, body: {state: "existing"}} :
    {status: 409, body: {error: "ai_already_requested"}};
  const id = randomUUID();
  const jobId = randomUUID();
  await tx.insert(aiReports).values({id, orderId: owner.orderId, roomId: owner.roomId, memberId: owner.memberId,
    revision: 0, consentVersion: "ai-v1", consentAt: now, expiresAt, requestHash});
  await tx.insert(jobs).values({id: jobId, orderId: owner.orderId, kind: "ai_report", revision: 0, payload: {
    reportId: id, input: {schemaVersion: aiSchema, promptVersion: aiPrompt, jobId, locale, model: aiModels[0],
      maxOutputTokens: 600, facts},
  }});
  return {status: 202, aiQueued: true, body: {state: "pending"}};
}

export function createAiJobs(db: Database, config: {provider: AiProvider; monthlyCents: number; requestCapCents: number; timeoutMs?: number},
  clock = () => new Date()) {
  const store = createAiLeaseStore(db, config, clock);
  const feature = {B2C_AI_ENABLED: "true"};
  return {
    async sweep() {
      const now = clock();
      const open = and(eq(jobs.kind, "ai_report"), isNull(jobs.finishedAt));
      const available = sql`(${jobs.leaseUntil} is null or ${jobs.leaseUntil} <= ${now.toISOString()}::timestamptz)`;
      const [job] = await db.transaction(async (tx) => {
        await tx.update(jobs).set({finishedAt: now, leaseUntil: null, payload: null})
          .where(and(open, eq(jobs.attempts, 3), available));
        const [next] = await tx.select({id: jobs.id}).from(jobs)
          .where(and(open, available, sql`${jobs.attempts} < 3`)).orderBy(jobs.id)
          .limit(1).for("update", {skipLocked: true});
        if (!next) return [];
        return tx.update(jobs).set({attempts: sql`${jobs.attempts} + 1`, leaseUntil: new Date(+now + 60_000)})
          .where(eq(jobs.id, next.id)).returning();
      });
      if (job) {
        const input = parseAiInput(job.payload?.input);
        const result = input?.jobId === job.id ? await processAiLease({
          env: feature, input, consentVersion: "ai-v1", attempt: job.attempts, store,
          provider: config.provider, timeoutMs: config.timeoutMs,
        }) : "invalid";
        if (result !== "ready" && result !== "duplicate") {
          const end = clock();
          const retry = (result === "timeout" || result === "retryable") && job.attempts < 3;
          await db.update(jobs).set(retry ? {leaseUntil: new Date(+end + 30_000)} :
            {finishedAt: end, leaseUntil: null, payload: null})
            .where(and(open, eq(jobs.id, job.id), eq(jobs.attempts, job.attempts), eq(jobs.leaseUntil, job.leaseUntil!)));
        }
      }
      const [next] = await db.select({at: jobs.leaseUntil}).from(jobs)
        .where(open).orderBy(sql`${jobs.leaseUntil} nulls first`).limit(1);
      return next ? next.at?.getTime() ?? +clock() : null;
    },
  };
}
