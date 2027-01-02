import {createCipheriv, createDecipheriv, createHmac, randomBytes} from "node:crypto";
import {openRelationshipDeletionLog, relationshipDeletionCheckpoint} from "./relationship-deletion-log.mts";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha256 = /^[0-9a-f]{64}$/;
const maxEnvelopeLength = 256 * 1024;

export type Checkpoint = {lineage: string; generation: number; records: number; sha256: string};
type Envelope = Checkpoint & {encryptedLedger: string};
export type PublishedCheckpoint = Envelope & {recordTags: string[]; previousReceiptHash: string; receiptHash: string};

export function recoveryRecordTags(ids: readonly string[], lineage: string, key: Buffer) {
  return ids.map((id) => createHmac("sha256", key)
    .update("unstandard-recovery-record-v1\0" + lineage + "\0" + id).digest("base64url")).sort();
}

function context(checkpoint: Checkpoint, key: Buffer) {
  if (key.length !== 32 || !uuid.test(checkpoint.lineage) || !sha256.test(checkpoint.sha256) ||
      !Number.isSafeInteger(checkpoint.generation) || checkpoint.generation < 1 ||
      !Number.isSafeInteger(checkpoint.records) || checkpoint.records < 0) {
    throw new Error("invalid_recovery_checkpoint");
  }
  return Buffer.from(JSON.stringify(["unstandard-b2c-ledger-v1", checkpoint.lineage,
    checkpoint.generation, checkpoint.records, checkpoint.sha256]));
}

export function sealRecoveryLedger(checkpoint: Checkpoint, ledger: Buffer, key: Buffer): Envelope {
  if (ledger.length > Math.floor(maxEnvelopeLength * 3 / 4) - 28) throw new Error("recovery_ledger_too_large");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(context(checkpoint, key));
  const sealed = Buffer.concat([nonce, cipher.update(ledger), cipher.final(), cipher.getAuthTag()]);
  return {...checkpoint, encryptedLedger: sealed.toString("base64url")};
}

export function openRecoveryLedger(envelope: Envelope, expected: Checkpoint, key: Buffer) {
  const aad = context(expected, key);
  if (!aad.equals(context(envelope, key)) || typeof envelope.encryptedLedger !== "string" ||
      envelope.encryptedLedger.length > maxEnvelopeLength || !/^[A-Za-z0-9_-]+$/.test(envelope.encryptedLedger)) {
    throw new Error("invalid_recovery_envelope");
  }
  const sealed = Buffer.from(envelope.encryptedLedger, "base64url");
  if (sealed.length < 28 || sealed.toString("base64url") !== envelope.encryptedLedger) {
    throw new Error("invalid_recovery_envelope");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]);
  } catch {
    throw new Error("invalid_recovery_envelope");
  }
}

export async function sealLocalDeletionLedger(path: string, lineage: string, generation: number, key: Buffer) {
  const log = openRelationshipDeletionLog(path, true, lineage);
  try {
    return await log.withReadSnapshot(async () => {
      const ids: string[] = [];
      for (;;) {
        const part = log.list(ids.at(-1) ?? "", 100);
        if (!part.length) break;
        ids.push(...part);
        if (ids.length * 37 > Math.floor(maxEnvelopeLength * 3 / 4) - 28) {
          throw new Error("recovery_ledger_too_large");
        }
      }
      const checkpoint = log.checkpoint();
      return {
        ...sealRecoveryLedger({lineage, generation, ...checkpoint}, Buffer.from(ids.join("\n")), key),
        recordTags: recoveryRecordTags(ids, lineage, key),
      };
    });
  } finally {
    log.close();
  }
}

export function verifySealedDeletionLedger(envelope: Envelope, expected: Checkpoint, key: Buffer) {
  const text = openRecoveryLedger(envelope, expected, key).toString("utf8");
  const ids = text ? text.split("\n") : [];
  const actual = relationshipDeletionCheckpoint(ids, expected.lineage);
  if (actual.records !== expected.records || actual.sha256 !== expected.sha256) {
    throw new Error("recovery_ledger_checkpoint_mismatch");
  }
  return ids;
}
