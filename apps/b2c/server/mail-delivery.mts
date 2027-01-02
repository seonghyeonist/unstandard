import { sandboxOrigin } from "./payment-config.mts";
import { realpath, stat, writeFile, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { MailSink } from "./payments.mts";
import { mailbox } from "./support.mts";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const validUuid = (value: unknown): value is string =>
  typeof value === "string" && value.length === 36 && uuid.test(value);

// The notice-only transport never includes links.
// Live reconciliation must keep working even if no delivery adapter is available.
export async function createMailSink(env: NodeJS.ProcessEnv, live: boolean, request = fetch,
    observePrivateReceipt?: (id: string) => void): Promise<MailSink> {
  if (observePrivateReceipt && (live || env.B2C_TEST_MAIL_TRANSPORT !== "resend-recovery"))
    throw new Error("private_receipt_observer_scope_invalid");
  if (live ? env.B2C_LIVE_MAIL_CONFIRM === "deliver-b2c-live" : env.B2C_TEST_MAIL_TRANSPORT === "resend-recovery") {
    return transactionalSink(env, live, request, observePrivateReceipt);
  }
  if (live) return async () => { throw new Error("live_mail_disabled"); };
  const path = env.B2C_LOCAL_MAIL_SINK;
  if (path && !env.B2C_TEST_MAIL_TRANSPORT) {
    const dir = await realpath(path);
    const target = await stat(dir);
    if (!isAbsolute(path) || dir === process.cwd() || dir.startsWith(process.cwd() + "/") ||
        !target.isDirectory() || (target.mode & 0o077) !== 0 || target.uid !== process.getuid?.()) {
      throw new Error("private_mail_sink_required");
    }
    return async (message) => {
      if (!validUuid(message.id)) throw new Error("invalid_message");
      const file = join(dir, message.id + ".json");
      const body = JSON.stringify(message);
      try {
        await writeFile(file, body, {flag: "wx", mode: 0o600});
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST") ||
            await readFile(file, "utf8") !== body) throw new Error("mail_sink_write_failed");
      }
    };
  }
  const from = mailbox(env.B2C_TEST_MAIL_FROM);
  const to = mailbox(env.B2C_TEST_INBOX);
  const key = env.B2C_TEST_RESEND_KEY;
  if (path || env.B2C_TEST_MAIL_TRANSPORT !== "resend-isolated" || !from || !to ||
      !key || env.B2C_PAYMENT_MODE !== "sandbox") throw new Error("test_delivery_not_configured");
  return async ({id, kind, url, to: recipient}) => {
    if (!validUuid(id) || to !== recipient || (kind !== "purchase" && kind !== "recovery"))
      throw new Error("test_mail_scope_mismatch");
    const ko = new URL(url).searchParams.get("lang") === "ko";
    const subject = kind === "purchase"
      ? (ko ? "구매 확인 · 14일 이용" : "Purchase confirmed · 14 days of access")
      : (ko ? "접근 복구 요청 접수" : "Access recovery requested");
    try {
      const response = await request("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: {"Content-Type": "application/json", Authorization: "Bearer " + key,
          "Idempotency-Key": "b2c-test/" + kind + "/" + id},
        body: JSON.stringify({from, to: [to], subject: "[UNSTANDARD TEST] " + subject,
          text: subject + "\n" + (ko ? "이 메일은 전달 시험용이며 결제나 접근 권한 변경은 없습니다." :
            "Delivery test only. No charge or access change.")}),
      });
      if (!response.ok || !validUuid((await response.json())?.id)) throw new Error();
    } catch {
      throw new Error("test_mail_unconfirmed");
    }
  };
}

// Links are off by default. Only the worker needs the sending credential.
function transactionalSink(env: NodeJS.ProcessEnv, live: boolean, request: typeof fetch,
    observePrivateReceipt?: (id: string) => void): MailSink {
  const from = mailbox(live ? env.B2C_LIVE_MAIL_FROM : env.B2C_TEST_MAIL_FROM);
  const key = live ? env.B2C_LIVE_RESEND_KEY : env.B2C_TEST_RESEND_KEY;
  const inbox = mailbox(env.B2C_TEST_INBOX);
  const origin = env.B2C_ORIGIN;
  if (!from || !key || !origin || env.B2C_LOCAL_MAIL_SINK ||
      (live ? env.NODE_ENV !== "production" || env.B2C_PAYMENT_MODE !== "live" ||
        origin !== "https://unstandard.app" || Object.keys(env).some(k => k.startsWith("B2C_TEST_"))
        : !inbox || env.B2C_PAYMENT_MODE !== "sandbox" || !origin.startsWith("https://") ||
          sandboxOrigin(origin) !== origin || Object.keys(env).some(k => k.startsWith("B2C_LIVE_")))) {
    throw new Error("invalid_delivery_scope");
  }
  return async ({id, kind, url, to}) => {
    if (!validUuid(id) || !mailbox(to) || (!live && to !== inbox) ||
        (kind !== "purchase" && kind !== "recovery")) throw new Error("invalid_recipient_or_message");
    const purchase = kind === "purchase";
    const match = /^\/recover\?lang=(ko|en)(?:#token=([a-zA-Z0-9_-]{43}))?$/.exec(url.slice(origin.length));
    if (!url.startsWith(origin) || !match || purchase === Boolean(match[2])) throw new Error("invalid_delivery_link");
    const ko = match[1] === "ko";
    const title = purchase ? (ko ? "구매 확인" : "Purchase confirmed") : (ko ? "접근 복구" : "Recover access");
    const instructions = purchase
      ? (ko ? "결제일부터 14일간 이용할 수 있어요. 접근 복구는 아래에서 요청하세요." :
          "Access lasts 14 days from payment. Request recovery below.")
      : (ko ? "발급 후 15분 안에 한 번만 사용할 수 있어요. 링크를 공유하지 마세요. 요청하지 않았다면 무시하세요." :
          "Use once within 15 minutes of issue. Keep this link private. Ignore it if you did not request it.");
    try {
      const response = await request("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: {"Content-Type": "application/json", Authorization: "Bearer " + key,
          "Idempotency-Key": (live ? "b2c-live/" : "b2c-fixture/") + kind + "/" + id},
        body: JSON.stringify({from, to: [to], subject: (live ? "UNSTANDARD · " : "[UNSTANDARD TEST] ") + title,
          text: instructions + "\n\n" + url}),
      });
      if (!response.ok) throw new Error();
      const receipt = (await response.json())?.id;
      if (!validUuid(receipt)) throw new Error();
      // Rehearsal observers receive only the validated provider delivery ID.
      // No request headers, recipient, URL or response body are forwarded.
      if (observePrivateReceipt) observePrivateReceipt(receipt);
    } catch {
      throw new Error("delivery_unconfirmed");
    }
  };
}
