import {recoveryReceiptHash} from "./recovery-receipt.mjs";
import {recoveryRecordTags, verifySealedDeletionLedger, type Checkpoint, type PublishedCheckpoint} from "./recovery-envelope.mts";
import {attestNeonRecoveryTarget, type NeonRecoveryTarget} from "./recovery-neon.mts";
import {inspectRecoveryTarget, matchRecoveryUrl} from "./recovery-target.mts";

export type RecoveryPreflight = {
  authority: string;
  operatorToken: string;
  operationId: string;
  checkpoint: Checkpoint & {receiptHash: string};
  target: NeonRecoveryTarget;
  neonApiKey: string;
  connectionString: string;
  ledgerKey: Buffer;
};

export async function prepareRecovery(input: RecoveryPreflight, dependencies = {fetch, inspectRecoveryTarget},
  requireBranchExpiry = false,
  existingRestore = false,
) {
  const authority = new URL(input.authority);
  if (authority.protocol !== "https:" || authority.href !== authority.origin + "/" ||
      !/^[0-9a-f]{64}$/.test(input.operatorToken) || input.ledgerKey.length !== 32 ||
      !/^[0-9a-f]{64}$/.test(input.checkpoint.receiptHash) ||
      input.checkpoint.lineage !== input.target.lineage || input.checkpoint.generation < 1) {
    throw new Error("invalid_recovery_preflight");
  }
  matchRecoveryUrl(input.connectionString, input.target);
  await attestNeonRecoveryTarget(input.target, input.neonApiKey, dependencies.fetch, requireBranchExpiry);
  const response = await dependencies.fetch(new URL(existingRestore ? "/check" : "/acquire", authority), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {authorization: "Bearer " + input.operatorToken, "content-type": "application/json"},
    body: JSON.stringify({operationId: input.operationId, lineage: input.checkpoint.lineage,
      generation: input.checkpoint.generation, receiptHash: input.checkpoint.receiptHash,
      ...(existingRestore ? {phase: "restoring", sha256: input.checkpoint.sha256} : {})}),
  });
  if (response.status !== 200) throw new Error(existingRestore ? "recovery_restore_not_held" : "recovery_operation_not_acquired");
  const grant = await response.json();
  if (grant?.generation !== input.checkpoint.generation || !grant.checkpoint || (existingRestore && grant.phase !== "restoring")) {
    throw new Error("recovery_authority_checkpoint_mismatch");
  }
  // A failure after acquisition intentionally leaves the operation held. Only
  // the operator may release it after confirming all writers remain stopped.
  const published: PublishedCheckpoint = grant.checkpoint;
  if (published.receiptHash !== input.checkpoint.receiptHash || !/^[0-9a-f]{64}$/.test(published.previousReceiptHash) ||
      !Array.isArray(published.recordTags) || published.recordTags.length !== input.checkpoint.records ||
      await recoveryReceiptHash(published, published.previousReceiptHash) !== input.checkpoint.receiptHash) {
    throw new Error("recovery_receipt_mismatch");
  }
  const orderIds = verifySealedDeletionLedger(published, input.checkpoint, input.ledgerKey);
  const recordTags = recoveryRecordTags(orderIds, input.checkpoint.lineage, input.ledgerKey);
  if (recordTags.some((tag, index) => published.recordTags[index] !== tag)) {
    throw new Error("recovery_record_tags_mismatch");
  }
  await dependencies.inspectRecoveryTarget(input.connectionString, input.target);
  await attestNeonRecoveryTarget(input.target, input.neonApiKey, dependencies.fetch, requireBranchExpiry);
  return {operationId: input.operationId, orderIds};
}
