import {verifySealedDeletionLedger, type Checkpoint} from "./recovery-envelope.mts";
import {inspectRecoveryTarget, matchRecoveryUrl, type RecoveryTarget} from "./recovery-target.mts";

type RecoveryPreflight = {
  authority: string;
  operatorToken: string;
  operationId: string;
  checkpoint: Checkpoint;
  target: RecoveryTarget;
  connectionString: string;
  ledgerKey: Buffer;
};

export async function prepareRecovery(input: RecoveryPreflight, dependencies = {fetch, inspectRecoveryTarget}) {
  const authority = new URL(input.authority);
  if (authority.protocol !== "https:" || authority.href !== authority.origin + "/" ||
      !/^[0-9a-f]{64}$/.test(input.operatorToken) || input.ledgerKey.length !== 32 ||
      input.checkpoint.lineage !== input.target.lineage || input.checkpoint.generation < 1) {
    throw new Error("invalid_recovery_preflight");
  }
  matchRecoveryUrl(input.connectionString, input.target);
  const response = await dependencies.fetch(new URL("/acquire", authority), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {authorization: "Bearer " + input.operatorToken, "content-type": "application/json"},
    body: JSON.stringify({operationId: input.operationId, lineage: input.checkpoint.lineage,
      generation: input.checkpoint.generation}),
  });
  if (response.status !== 200) throw new Error("recovery_operation_not_acquired");
  const grant = await response.json();
  if (grant?.generation !== input.checkpoint.generation || !grant.checkpoint) {
    throw new Error("recovery_authority_checkpoint_mismatch");
  }
  // A failure after acquisition intentionally leaves the operation held. Only
  // the operator may release it after confirming all writers remain stopped.
  const orderIds = verifySealedDeletionLedger(grant.checkpoint, input.checkpoint, input.ledgerKey);
  await dependencies.inspectRecoveryTarget(input.connectionString, input.target);
  return {operationId: input.operationId, orderIds};
}
