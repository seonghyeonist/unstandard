// Both the recovery client and the Durable Object commit to the same byte sequence.
/**
 * @param {{lineage: string, generation: number, records: number, sha256: string,
 *   encryptedLedger: string, recordTags: string[]}} checkpoint
 * @param {string} previousReceiptHash
 */
export async function recoveryReceiptHash(checkpoint, previousReceiptHash) {
  const input = new TextEncoder().encode(JSON.stringify([
    "unstandard-recovery-receipt-v1", previousReceiptHash, checkpoint.lineage,
    checkpoint.generation, checkpoint.records, checkpoint.sha256,
    checkpoint.encryptedLedger, checkpoint.recordTags,
  ]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
