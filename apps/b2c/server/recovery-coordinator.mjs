import {recoveryReceiptHash} from "./recovery-receipt.mjs";

// The coordinator lives in a separate failure domain. Its executor never receives
// authority to reset generations or expire an active operation.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const maxBodyBytes = 640 * 1024;
const maxRecords = 5313;
const genesisReceipt = "0".repeat(64);
const recordTag = /^[A-Za-z0-9_-]{43}$/;
const maxEnvelopeLength = 256 * 1024;
const restoreNext = new Map([
  ["locked", "restoring"],
  ["restoring", "replaying"],
  ["replaying", "verifying"],
  ["verifying", "verified"],
]);
const response = (status, data) => Response.json(data, {status, headers: {"Cache-Control": "no-store"}});

function matchesToken(header, secret) {
  if (typeof secret !== "string" || !hash.test(secret) || typeof header !== "string") return false;
  const actual = new TextEncoder().encode(header);
  const expected = new TextEncoder().encode("Bearer " + secret);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index++) difference |= actual[index] ^ expected[index];
  return difference === 0;
}

async function parseBody(request) {
  const stream = request.body?.getReader();
  if (!stream) return null;
  try {
    let size = 0;
    const parts = [];
    for (;;) {
      const result = await stream.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maxBodyBytes) return null;
      parts.push(result.value);
    }
    const input = JSON.parse(await new Blob(parts).text());
    return input && typeof input === "object" && !Array.isArray(input) ? input : null;
  } catch {
    return null;
  } finally {
    await stream.cancel().catch(() => {});
    stream.releaseLock();
  }
}

export async function handleRecoveryRequest(storage, env, request) {
  const action = new URL(request.url).pathname;
  const header = request.headers.get("authorization");
  const credentials = [env.RECOVERY_MAINTENANCE_TOKEN, env.RECOVERY_OPERATOR_TOKEN, env.RECOVERY_VERIFIER_TOKEN];
  if (credentials.some(token => typeof token !== "string" || !hash.test(token)) ||
      new Set(credentials).size !== credentials.length || !uuid.test(env.RECOVERY_LINEAGE ?? "")) {
    return response(503, {error: "authority_unconfigured"});
  }
  const operator = matchesToken(header, env.RECOVERY_OPERATOR_TOKEN);
  const maintainer = matchesToken(header, env.RECOVERY_MAINTENANCE_TOKEN);
  const verifier = matchesToken(header, env.RECOVERY_VERIFIER_TOKEN);
  if (action === "/write-admission") {
    if (request.method !== "GET") return response(404, {error: "unknown_operation"});
    const token = env.RECOVERY_ADMISSION_TOKEN;
    if (typeof token !== "string" || !hash.test(token) || credentials.includes(token)) {
      return response(503, {error: "authority_unconfigured"});
    }
    if (!matchesToken(header, token)) return response(401, {error: "unauthorized"});
    const [status, data] = await storage.transaction(async (tx) => {
      if (await tx.get("active")) return [409, {error: "recovery_write_paused"}];
      const head = await tx.get("head");
      if (!head || head.lineage !== env.RECOVERY_LINEAGE ||
          !Number.isSafeInteger(head.generation) || head.generation < 1 ||
          !hash.test(head.receiptHash ?? "") || !hash.test(head.sha256 ?? "") ||
          !Array.isArray(head.recordTags)) return [503, {error: "authority_checkpoint_unavailable"}];
      const receipt = await tx.get("receipt:" + head.generation);
      if (receipt?.receiptHash !== head.receiptHash || receipt?.sha256 !== head.sha256 ||
          receipt?.generation !== head.generation) return [503, {error: "authority_checkpoint_unavailable"}];
      return [200, {lineage: head.lineage, generation: head.generation, receiptHash: head.receiptHash}];
    });
    return response(status, data);
  }
  if (!operator && !maintainer && !verifier) return response(401, {error: "unauthorized"});
  if (request.method !== "POST" || !["/acquire", "/publish", "/check", "/transition", "/release"].includes(action)) {
    return response(404, {error: "unknown_operation"});
  }
  if (verifier && (action === "/acquire" || action === "/publish")) {
    return response(403, {error: "verifier_action_forbidden"});
  }
  const body = await parseBody(request);
  if (!body || typeof body.operationId !== "string" || !uuid.test(body.operationId) || body.lineage !== env.RECOVERY_LINEAGE) {
    return response(400, {error: "invalid_operation"});
  }
  const {operationId} = body;
  const purpose = maintainer ? "maintenance" : "restore";
  if (action === "/publish" && (operator || typeof body.sha256 !== "string" || !hash.test(body.sha256) ||
      !Number.isSafeInteger(body.records) || body.records < 0 || body.records > maxRecords ||
      !Array.isArray(body.recordTags) || body.recordTags.length !== body.records ||
      body.recordTags.some((tag, index) => typeof tag !== "string" || !recordTag.test(tag) ||
        (index > 0 && body.recordTags[index - 1] >= tag)) ||
      typeof body.encryptedLedger !== "string" || body.encryptedLedger.length < 38 ||
      body.encryptedLedger.length > maxEnvelopeLength || !/^[A-Za-z0-9_-]+$/.test(body.encryptedLedger))) {
    return response(400, {error: "invalid_checkpoint"});
  }
  if (action !== "/release" && (!Number.isSafeInteger(body.generation) || body.generation < 0)) {
    return response(400, {error: "invalid_generation"});
  }
  // Only data is returned from the transaction. Response construction happens after commit.
  const [status, data] = await storage.transaction(async (tx) => {
    const head = await tx.get("head");
    const generation = head?.generation ?? 0;
    const lock = await tx.get("active");
    const ownsLock = lock?.operationId === operationId && lock.purpose === purpose;
    if (head && head.lineage !== env.RECOVERY_LINEAGE) return [409, {error: "authority_lineage_mismatch"}];
    if (head && (typeof head.receiptHash !== "string" || !hash.test(head.receiptHash) ||
      typeof head.sha256 !== "string" || !hash.test(head.sha256) || !Array.isArray(head.recordTags))) {
      return [409, {error: "authority_legacy_checkpoint"}];
    }
    if (action === "/acquire") {
      if (body.generation !== generation || (operator && !head)) return [409, {error: "stale_generation"}];
      if (head && body.receiptHash !== head.receiptHash) return [409, {error: "receipt_mismatch"}];
      if (lock) return [409, {error: "operation_in_progress"}];
      if (await tx.get("used:" + operationId)) return [409, {error: "operation_already_used"}];
      await tx.put("used:" + operationId, true);
      await tx.put("active", {operationId, purpose, generation, ...(operator ? {phase: "locked"} : {})});
      return [200, {generation, checkpoint: operator ? head : undefined}];
    }
    if (!ownsLock) return [409, {error: "operation_not_held"}];
    if (action === "/check") {
      if ((!operator && !(verifier && ["verifying", "verified", "quarantined"].includes(lock.phase))) ||
          lock.phase !== body.phase || lock.generation !== generation ||
          body.generation !== generation || head?.receiptHash !== body.receiptHash ||
          head?.sha256 !== body.sha256) return [409, {error: "restore_checkpoint_changed"}];
      return [200, {generation, phase: lock.phase, ...(lock.phase === "restoring" ? {checkpoint: head} : {})}];
    }
    if (action === "/transition") {
      if (maintainer || body.generation !== generation || lock.generation !== generation ||
          !head || body.sha256 !== head.sha256 || body.receiptHash !== head.receiptHash) {
        return [409, {error: "restore_checkpoint_changed"}];
      }
      if (typeof body.phase !== "string") return [400, {error: "invalid_restore_phase"}];
      if (verifier !== (body.phase === "verified")) {
        return [403, {error: "restore_transition_credential_mismatch"}];
      }
      const phase = lock.phase ?? "locked";
      if (body.expectedPhase !== phase ||
          (body.phase !== restoreNext.get(phase) &&
            !(body.phase === "quarantined" && phase !== "quarantined"))) {
        return [409, {error: "restore_phase_mismatch"}];
      }
      await tx.put("active", {...lock, phase: body.phase});
      return [200, {generation, phase: body.phase}];
    }
    if (action === "/release") {
      if (maintainer && generation <= lock.generation) return [409, {error: "checkpoint_unpublished"}];
      if (!maintainer && !["verified", "aborted"].includes(body.disposition)) {
        return [400, {error: "restore_disposition_required"}];
      }
      const restoreReleaseAllowed = verifier
        ? lock.generation === generation && (body.disposition === "verified" ? lock.phase === "verified" : lock.phase === "quarantined")
        : operator && body.disposition === "aborted" && (lock.phase ?? "locked") === "locked";
      if (!maintainer && !restoreReleaseAllowed) {
        return [409, {error: "restore_release_not_allowed"}];
      }
      await tx.delete("active");
      return [200, {generation}];
    }
    if (body.generation !== lock.generation || lock.generation === Number.MAX_SAFE_INTEGER) {
      return [409, {error: "stale_generation"}];
    }
    const next = {lineage: env.RECOVERY_LINEAGE, generation: body.generation + 1, sha256: body.sha256,
      records: body.records, encryptedLedger: body.encryptedLedger, recordTags: body.recordTags};
    const previousReceiptHash = generation === next.generation ? head.previousReceiptHash : head?.receiptHash ?? genesisReceipt;
    const receiptHash = await recoveryReceiptHash(next, previousReceiptHash);
    if (generation === next.generation) {
      if (head.receiptHash === receiptHash) return [200, {generation, receiptHash}];
      return [409, {error: "publication_already_committed"}];
    }
    if (generation !== body.generation) return [409, {error: "stale_generation"}];
    const previousTags = new Set(head?.recordTags ?? []);
    const addedTags = next.recordTags.filter((tag) => !previousTags.delete(tag));
    if (previousTags.size || (head && !addedTags.length && body.sha256 !== head.sha256)) {
      return [409, {error: "checkpoint_not_append_only"}];
    }
    const historyKey = "receipt:" + next.generation;
    if (await tx.get(historyKey)) return [409, {error: "receipt_already_exists"}];
    await tx.put(historyKey, {receiptHash, previousReceiptHash, sha256: next.sha256,
      generation: next.generation, firstSequence: (head?.records ?? 0) + 1, addedTags});
    await tx.put("head", {...next, previousReceiptHash, receiptHash});
    return [200, {generation: next.generation, receiptHash}];
  });
  return response(status, data);
}
