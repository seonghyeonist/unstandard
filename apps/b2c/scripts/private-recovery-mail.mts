import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat, open, realpath} from "node:fs/promises";
import {isAbsolute, join, normalize} from "node:path";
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

type LedgerScope = {runId: string; origin: string; inbox: string; sender: string; revision: string};

export function recoveryScope(scope: LedgerScope) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(scope.runId) ||
      !/^[a-f0-9]{40}$/.test(scope.revision)) throw new Error("private_mail_ledger_scope_invalid");
  return createHash("sha256").update(JSON.stringify(["b2c-private-recovery-v1", scope.runId,
    scope.origin, scope.inbox, scope.sender, scope.revision])).digest("hex") + "\n";
}

// A pre-registered run occupies a dedicated directory on a trusted private durable mount.
export async function openRecoveryLedger(path: string, scope: LedgerScope) {
  if (process.platform !== "linux") throw new Error("private_mail_ledger_linux_required");
  const expected = recoveryScope(scope);
  const uid = process.getuid?.();
  if (uid === undefined || !isAbsolute(path) || path !== normalize(path) || await realpath(path) !== path)
    throw new Error("private_mail_ledger_path_invalid");
  const directory = await lstat(path);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0)
    throw new Error("private_mail_ledger_permissions_invalid");
  async function verifyManifest(base: string) {
    const manifest = await open(join(base, "scope.sha256"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await manifest.stat();
      if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0 || stat.size !== 65 ||
          await manifest.readFile("utf8") !== expected) throw new Error("private_mail_ledger_scope_mismatch");
    } finally {
      await manifest.close();
    }
  }
  await verifyManifest(path);
  const marker = join(path, "attempt.reserved");
  try {
    await lstat(marker);
    throw new Error("private_mail_ledger_attempt_already_reserved");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  return async () => {
    const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const current = await dir.stat();
      const sameDirectory = (stat: typeof current) => stat.dev === directory.dev && stat.ino === directory.ino &&
        stat.uid === uid && stat.isDirectory() && (stat.mode & 0o077) === 0;
      if (!sameDirectory(current)) throw new Error("private_mail_ledger_identity_changed");
      // Pin both file operations and directory fsync to this exact open directory.
      const fdPath = "/proc/self/fd/" + dir.fd;
      await verifyManifest(fdPath);
      const handle = await open(join(fdPath, "attempt.reserved"), "wx", 0o600);
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await dir.sync();
      if (!sameDirectory(await lstat(path))) throw new Error("private_mail_ledger_identity_changed");
    } finally {
      await dir.close();
    }
  };
}

// At most one network send attempt, including on a provider timeout or concurrent callback.
export function oneRecoveryMail(inbox: string, send: MailSink, reserve: () => Promise<void>) {
  let attempts = 0;
  let accepted = 0;
  const sink: MailSink = async ({id, to, url, kind}) => {
    // Reserve asynchronously only after capturing the exact reviewed envelope.
    const message = Object.freeze({id, to, url, kind});
    if (message.to !== inbox) throw new Error("private_recovery_mail_recipient_mismatch");
    // The synthetic purchase-index job must complete without sending a purchase notice.
    if (message.kind === "purchase") return;
    if (message.kind !== "recovery" || attempts !== 0) throw new Error("private_recovery_mail_attempt_limit");
    attempts++;
    await reserve();
    await send(message);
    accepted++;
  };
  return {sink, counts: () => ({attempts, accepted})};
}
