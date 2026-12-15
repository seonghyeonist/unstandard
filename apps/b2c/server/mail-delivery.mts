import { realpath, stat, writeFile, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { MailSink } from "./payments.mts";
import { mailbox } from "./support.mts";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Test delivery never transports a bearer URL or authorizes a customer.
// Live reconciliation must keep working even if no delivery adapter is available.
export async function createMailSink(env: NodeJS.ProcessEnv, live: boolean, request = fetch): Promise<MailSink> {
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
      if (!uuid.test(message.id)) throw new Error("invalid_message");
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
    if (!uuid.test(id) || to !== recipient || (kind !== "purchase" && kind !== "recovery"))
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
      if (!response.ok || !uuid.test((await response.json())?.id)) throw new Error();
    } catch {
      throw new Error("test_mail_unconfirmed");
    }
  };
}
