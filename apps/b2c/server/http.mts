import {proofDigest} from "./payments.mts";
import type {AgeAdmission} from "./age-admission.mts";
import { createServer } from "node:http";
import type { HttpRequest, HttpResponse } from "./request.mts";
import { readFile } from "node:fs/promises";
import type { Repository } from "./repository.mts";
import { readSessionCookie } from "./session.mts";
import { json } from "./response.mts";
import type { createPaymentHandler } from "./payment-http.mts";
import { isTimeZone, parseCardInput } from "./personal-card.mts";
import type { createFunnelRecorder } from "./funnel.mts";
import type { ProductRateScope } from "./product-rate.mts";
import type { PairOperation } from "./pair-repository.mts";
import { servePair } from "./pair-page.mts";
import { serveInvite } from "./invite-page.mts";
import { servePersonalCard } from "./personal-card-page.mts";
import { hasSandboxAccess, polarWebhookPath, sandboxAuthChallenge } from "./sandbox-access.mts";
import { merchantReview } from "./merchant-review.mts";
import { renderHelp } from "./support.mts";
import { serveCheckout } from "./checkout.mts";
import { landingPolicy, renderLanding } from "../src/landing.mjs";
import { isAiGoal } from "./ai-jobs.mts";
import type { WriteAdmission } from "./write-admission.mts";

const root = new URL("../dist/", import.meta.url);
const assets = new Map([
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ...["client", "copy", "receipt", "view"].map((name) =>
    ["/" + name + ".mjs", [name + ".mjs", "text/javascript; charset=utf-8"]] as [string, string[]]),
]);
const roomPath = /^\/api\/b2c\/rooms\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(\/me)?$/i;

async function readJson(req: HttpRequest, limit: number) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    return {status: 415} as const;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    bytes += chunk.length;
    if (bytes > limit) return {status: 413} as const;
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {status: 400} as const;
  }
  return {status: 200, value} as const;
}

async function readUpdate(req: HttpRequest) {
  const result = await readJson(req, 1024);
  if (result.status !== 200) return result;
  const {value} = result;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {status: 422} as const;
  const {locale, revision} = value as Record<string, unknown>;
  if (Object.keys(value).length !== 2 || (locale !== "en" && locale !== "ko") ||
      typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision >= 2_147_483_647) {
    return {status: 422} as const;
  }
  return {status: 200, locale, revision} as const;
}

type AppOptions = {
  age?: AgeAdmission;
  reviewKey?: string;
  live?: boolean;
  checkoutPaused?: boolean;
  payment?: ReturnType<typeof createPaymentHandler>;
  serveStatic?: boolean;
  recordFunnel?: ReturnType<typeof createFunnelRecorder>;
  productRate?: (scope: ProductRateScope, request: HttpRequest) => Promise<number>;
  runCardJob?: (orderId: string) => Promise<void>;
  ai?: {wake: () => void};
  writeAdmission?: WriteAdmission;
};

export function createAppHandler(repository: Repository, origin: string, options: AppOptions = {}) {
  const age = options.age;
  if (age && (options.live !== false || options.reviewKey !== undefined || !options.payment)) {
    throw Error("isolated_age_gate_required");
  }
  const reviewKey = options.reviewKey;
  if (reviewKey !== undefined && (!/^[a-f0-9]{64}$/i.test(reviewKey) ||
      options.live !== false || options.checkoutPaused !== true || !options.payment)) {
    throw Error("invalid_merchant_review_config");
  }
  const expectedOrigin = new URL(origin);
  const loopbackHttp = expectedOrigin.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(expectedOrigin.hostname);
  if (expectedOrigin.origin !== origin || (expectedOrigin.protocol !== "https:" && !loopbackHttp)) {
    throw new Error("B2C_ORIGIN must be an exact HTTPS origin or a loopback HTTP origin");
  }

  return async (req: HttpRequest, res: HttpResponse) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    try {
      // No commercial market is approved for admission. Keep protected
      // sandbox review and existing order claims, recovery and signed webhooks.
      const review = reviewKey !== undefined && ["/merchant-review", "/", "/api/b2c/landing"].includes(path);
      if (reviewKey !== undefined && path !== polarWebhookPath) {
        if (!hasSandboxAccess(reviewKey, req.headers.authorization)) {
          res.writeHead(401, {"Cache-Control": "no-store", "WWW-Authenticate": sandboxAuthChallenge});
          res.end();
          return;
        }
      }
      if ((reviewKey !== undefined || options.live === true) &&
          ["/api/b2c/orders", "/api/b2c/me/invite", "/api/b2c/invites/claim",
            "/api/b2c/invite", "/invite", "/api/b2c/invite-script"].includes(path)) {
        return json(res, 403, {error: "enrollment_closed"});
      }
      if (options.live === true && ["/", "/api/b2c/landing", "/index.html"].includes(path)) {
        return json(res, 403, {error: "enrollment_closed"});
      }
      if (age && path === "/api/b2c/webhooks/didit") {
        if (await options.writeAdmission?.()) return json(res, 503, {received:false});
        const status = await age.receive(req);
        return json(res, status, {received:status===200});
      }
      const page = path === "/api/b2c/checkout" ? "/checkout" : path === "/api/b2c/recover" ? "/recover" : path;
      if (servePersonalCard(req, res, path) || serveInvite(req, res, path) || servePair(req, res, path)) return;
      if (options.payment && serveCheckout(req, res, page, options.live, options.live === true || options.checkoutPaused)) return;
      if ((review || path === "/help" || path === "/api/b2c/help") && (req.method === "GET" || req.method === "HEAD")) {
        const ko = new URLSearchParams(req.url?.split("?", 2)[1]).get("lang") === "ko";
        res.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
        const render = review ? merchantReview : renderHelp;
        res.end(req.method === "HEAD" ? undefined : render(ko, process.env.B2C_SUPPORT_EMAIL));
        return;
      }
      if (options.payment && await options.payment(req, res, path, age)) return;
      if ((path === "/" || path === "/api/b2c/landing") && (req.method === "GET" || req.method === "HEAD")) {
        const query = new URLSearchParams(req.url?.split("?", 2)[1]);
        const locale = query.get("lang") === "ko" ? "ko" : "en";
        if (req.method === "GET") await options.recordFunnel?.(query.get("sample") === "1" ? "sample_view" : "landing");
        res.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer", "Content-Security-Policy": landingPolicy,
          "X-Content-Type-Options": "nosniff"});
        res.end(req.method === "HEAD" ? undefined : renderLanding(locale, Boolean(options.payment) && !options.checkoutPaused));
        return;
      }
      const asset = options.serveStatic === false ? undefined : assets.get(path);
      if (asset && (req.method === "GET" || req.method === "HEAD")) {
        const [name, contentType] = asset;
        const file = await readFile(new URL(name, root));
        res.writeHead(200, {"Content-Type": contentType, "X-Content-Type-Options": "nosniff"});
        res.end(req.method === "HEAD" ? undefined : file);
        return;
      }

      const match = roomPath.exec(path);
      const cardPath = path === "/api/b2c/me/card";
      const cardInput = path === "/api/b2c/me/card/input";
      const invite = path === "/api/b2c/me/invite";
      const inviteClaim = path === "/api/b2c/invites/claim";
      const ai = path === "/api/b2c/me/ai";
      if (ai && !options.ai) return json(res, 404, {error: "not_found"});
      const pair = /^\/api\/b2c\/me\/pair(?:\/(start|submit|accept|withdraw|checkin))?$/.exec(path);
      if (!match && !cardPath && !cardInput && !invite && !inviteClaim && !pair && !ai) return json(res, 404, {error: "not_found"});
      const method = cardInput || invite || inviteClaim || pair?.[1] || (ai && req.method === "POST") ?
        "POST" : match?.[2] ? "PATCH" : "GET";
      const isWrite = method !== "GET";
      if (req.method !== method) {
        res.setHeader("Allow", method);
        return json(res, 405, {error: "method_not_allowed"});
      }
      if (isWrite && req.headers.origin !== expectedOrigin.origin) return json(res, 403, {error: "origin"});
      const digest = readSessionCookie(req.headers.cookie);
      if (!inviteClaim && !digest) return json(res, 401, {error: "unauthenticated"});
      if (isWrite && options.writeAdmission) {
        const denied = await options.writeAdmission();
        if (denied) return json(res, 503, {error: denied});
      }
      const scope = inviteClaim ? "invite-claim" : invite ? "invite-create" :
        cardInput ? "card-input" : pair?.[1] ? "pair-write" : null;
      if (scope && options.productRate && (inviteClaim || digest)) {
        const rate = await options.productRate(scope, req);
        if (rate !== 200) return json(res, rate, {error: rate === 429 ? "rate_limit" : "temporarily_unavailable"});
      }
      if (inviteClaim) {
        if (digest) return json(res, 409, {error: "existing_session"});
        const body = await readJson(req, 1024);
        if (body.status !== 200) return json(res, body.status, {error: "invalid_input"});
        const {token, consent, locale, timeZone} = (body.value ?? {}) as Record<string, unknown>;
        if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || consent !== true ||
            (locale !== "en" && locale !== "ko") || !isTimeZone(timeZone)) {
          return json(res, 422, {error: "invalid_input"});
        }
        const claimed = await repository.claimInvite(token, locale, timeZone, age, proofDigest(req.headers.cookie));
        if (!claimed) return json(res, 404, {error: "invite_unavailable"});
        await options.recordFunnel?.("invite_claim", claimed.roomId);
        res.setHeader("Set-Cookie", claimed.cookie);
        return json(res, 200, {state: "joined"});
      }
      if (!digest) return json(res, 401, {error: "unauthenticated"});

      if (ai) {
        if (!isWrite) {
          const result = await repository.access(digest, {type: "ai_status"});
          return json(res, result.status, result.body);
        }
        const body = await readJson(req, 512);
        if (body.status !== 200) return json(res, body.status, {error: "invalid_input"});
        const {consent, consentVersion, goal, ...other} = (body.value ?? {}) as Record<string, unknown>;
        if (consent !== true || consentVersion !== "ai-v1" || !isAiGoal(goal) || Object.keys(other).length) {
          return json(res, 422, {error: "invalid_input"});
        }
        const result = await repository.access(digest, {type: "ai_request", goal});
        if ("aiQueued" in result) options.ai?.wake();
        return json(res, result.status, result.body);
      }

      if (pair) {
        let operation: PairOperation = {type: "pair_status"};
        if (pair[1]) {
          const body = await readJson(req, 8192);
          if (body.status !== 200) return json(res, body.status, {error: "invalid_input"});
          const {revision, choices, candidateId, response, stopContact} = (body.value ?? {}) as Record<string, unknown>;
          if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || revision > 2_147_483_646) {
            return json(res, 422, {error: "invalid_input"});
          }
          if (pair[1] === "accept") {
            if (typeof candidateId !== "string" || candidateId.length > 40) return json(res, 422, {error: "invalid_input"});
            operation = {type: "pair_accept", revision, candidateId};
          } else if (pair[1] === "submit") operation = {type: "pair_submit", revision, choices};
          else if (pair[1] === "start") operation = {type: "pair_start", revision};
          else if (pair[1] === "checkin") {
            if ((response !== "kept" && response !== "adjust" && response !== "skip") || typeof stopContact !== "boolean") {
              return json(res, 422, {error: "invalid_input"});
            }
            operation = {type: "pair_checkin", revision, response, stopContact};
          } else operation = {type: "pair_withdraw", revision};
        }
        const result = await repository.access(digest, operation);
        if ("funnel" in result && result.funnel) {
          await options.recordFunnel?.(result.funnel.event, result.funnel.key);
        }
        return json(res, result.status, result.body);
      }
      if (invite) {
        const result = await repository.access(digest, {type: "invite"});
        return json(res, result.status, result.body);
      }
      if (cardInput) {
        const body = await readJson(req, 12_288);
        if (body.status === 413) res.setHeader("Connection", "close");
        if (body.status !== 200) return json(res, body.status, {error: "invalid_input"});
        const input = parseCardInput(body.value);
        if (!input) return json(res, 422, {error: "invalid_input"});
        const result = await repository.access(digest, {type: "card_input", input});
        if ("queuedOrderId" in result && result.queuedOrderId && options.runCardJob) {
          await options.runCardJob(result.queuedOrderId).catch(() => console.error("b2c_card_worker_failed"));
        }
        return json(res, result.status, result.body);
      }
      if (isWrite && match) {
        const input = await readUpdate(req);
        if (input.status === 413) res.setHeader("Connection", "close");
        if (input.status !== 200) return json(res, input.status, {error: "invalid_input"});
        const result = await repository.access(digest, {
          type: "locale", roomId: match[1].toLowerCase(), locale: input.locale, revision: input.revision,
        });
        return json(res, result.status, result.body);
      }

      const result = await repository.access(digest, match ? {type: "room", roomId: match[1].toLowerCase()} : {type: "card"});
      if ("funnel" in result && result.funnel) await options.recordFunnel?.(result.funnel.event, result.funnel.key);
      return json(res, result.status, result.body);
    } catch {
      console.error("b2c_request_failed");
      if (!res.headersSent) json(res, 503, {error: "temporarily_unavailable"});
    }
  };
}

export function createAppServer(repository: Repository, origin: string, options: AppOptions = {}) {
  return createServer(createAppHandler(repository, origin, options));
}
