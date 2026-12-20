import {isIP} from "node:net";
import type {MailSink} from "../server/payments.mts";
import {sandboxOrigin} from "../server/payment-config.mts";

export function privateMailOrigin(raw: string) {
  let origin: string;
  try {
    origin = sandboxOrigin(raw);
  } catch {
    throw new Error("private_recovery_mail_origin_required");
  }
  const host = new URL(origin).hostname;
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || host.endsWith(".") ||
      host === "unstandard-b2c-p2.onrender.com" ||
      ["localhost", "local", "internal", "trycloudflare.com", "pinggy-free.link", "lhr.life", "localhost.run"].some(
        suffix => host === suffix || host.endsWith("." + suffix)
      )) throw new Error("private_recovery_mail_origin_required");
  return origin;
}

// At most one network send attempt, including on a provider timeout or concurrent callback.
export function oneRecoveryMail(inbox: string, send: MailSink) {
  let attempts = 0;
  let accepted = 0;
  const sink: MailSink = async message => {
    if (message.to !== inbox) throw new Error("private_recovery_mail_recipient_mismatch");
    // The synthetic purchase-index job must complete without sending a purchase notice.
    if (message.kind === "purchase") return;
    if (message.kind !== "recovery" || attempts !== 0) throw new Error("private_recovery_mail_attempt_limit");
    attempts++;
    await send(message);
    accepted++;
  };
  return {sink, counts: () => ({attempts, accepted})};
}
