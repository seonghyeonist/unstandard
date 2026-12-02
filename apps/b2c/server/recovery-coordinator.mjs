// The coordinator lives in a separate failure domain. Its executor never receives
// authority to reset generations or expire an active operation.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const maxBodyBytes = 384 * 1024;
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
  if (!hash.test(env.RECOVERY_MAINTENANCE_TOKEN ?? "") || !hash.test(env.RECOVERY_OPERATOR_TOKEN ?? "") ||
      env.RECOVERY_MAINTENANCE_TOKEN === env.RECOVERY_OPERATOR_TOKEN || !uuid.test(env.RECOVERY_LINEAGE ?? "")) {
    return response(503, {error: "authority_unconfigured"});
  }
  const operator = matchesToken(header, env.RECOVERY_OPERATOR_TOKEN);
  const maintainer = matchesToken(header, env.RECOVERY_MAINTENANCE_TOKEN);
  if (!operator && !maintainer) return response(401, {error: "unauthorized"});
  if (request.method !== "POST" || !["/acquire", "/publish", "/transition", "/release"].includes(action)) {
    return response(404, {error: "unknown_operation"});
  }
  const body = await parseBody(request);
  if (!body || !uuid.test(body.operationId ?? "") || body.lineage !== env.RECOVERY_LINEAGE) {
    return response(400, {error: "invalid_operation"});
  }
  const {operationId} = body;
  const purpose = operator ? "restore" : "maintenance";
  if (action === "/publish" && (operator || !hash.test(body.sha256 ?? "") ||
      !Number.isSafeInteger(body.records) || body.records < 0 ||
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
    if (action === "/acquire") {
      if (body.generation !== generation || (operator && !head)) return [409, {error: "stale_generation"}];
      if (lock) return [409, {error: "operation_in_progress"}];
      if (await tx.get("used:" + operationId)) return [409, {error: "operation_already_used"}];
      await tx.put("used:" + operationId, true);
      await tx.put("active", {operationId, purpose, generation, ...(operator ? {phase: "locked"} : {})});
      return [200, {generation, checkpoint: operator ? head : undefined}];
    }
    if (!ownsLock) return [409, {error: "operation_not_held"}];
    if (action === "/transition") {
      if (!operator || body.generation !== generation || lock.generation !== generation ||
          !head || body.sha256 !== head.sha256) {
        return [409, {error: "restore_checkpoint_changed"}];
      }
      if (typeof body.phase !== "string") return [400, {error: "invalid_restore_phase"}];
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
      if (operator && !["verified", "aborted"].includes(body.disposition)) {
        return [400, {error: "restore_disposition_required"}];
      }
      if (operator && ((body.disposition === "verified" &&
          (lock.phase !== "verified" || lock.generation !== generation)) ||
          (body.disposition === "aborted" && !["locked", "quarantined"].includes(lock.phase ?? "locked")))) {
        return [409, {error: "restore_release_not_allowed"}];
      }
      await tx.delete("active");
      return [200, {generation}];
    }
    if (body.generation !== generation || generation === Number.MAX_SAFE_INTEGER ||
        (head && (body.records < head.records || (body.records === head.records && body.sha256 !== head.sha256)))) return [409, {error: "stale_generation"}];
    const next = {lineage: env.RECOVERY_LINEAGE, generation: generation + 1, sha256: body.sha256,
      records: body.records, encryptedLedger: body.encryptedLedger};
    await tx.put("head", next);
    return [200, {generation: next.generation}];
  });
  return response(status, data);
}
