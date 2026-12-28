import {fixed, matchesQuota, record, singleWriter} from "./launch-capacity.mts";
import type {RecoveryTarget} from "./recovery-target.mts";

export type NeonRecoveryTarget = RecoveryTarget & {
  organizationId: string;
  projectId: string;
  branchId: string;
  parentBranchId: string;
  endpointId: string;
  rehearsal?: {
    restorePointUtc: string;
    firstDeletionUtc: string;
    activeOrderId: string;
    settlementOrderId: string;
  };
};

// Normalize UTC fractions without dropping PostgreSQL microseconds.
function utcInstant(value: unknown) {
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/.exec(value);
  if (!match) return null;
  const seconds = new Date(match[1] + "Z");
  if (!Number.isFinite(+seconds) || seconds.toISOString().slice(0, 19) !== match[1]) return null;
  return match[1] + "." + (match[2] ?? "").padEnd(9, "0") + "Z";
}

export async function attestNeonRecoveryTarget(target: NeonRecoveryTarget, apiKey: string, request: typeof fetch,
  requireBranchExpiry = false,
) {
  if (!/^[A-Za-z0-9._~-]{16,512}$/.test(apiKey) ||
      !/^org-[a-z0-9-]{1,56}$/.test(target.organizationId) || !/^[a-z0-9-]{1,60}$/.test(target.projectId) ||
      !/^br-[a-z0-9-]{1,57}$/.test(target.branchId) || !/^br-[a-z0-9-]{1,57}$/.test(target.parentBranchId) ||
      target.branchId === target.parentBranchId || !/^ep-[a-z0-9-]{1,57}$/.test(target.endpointId) ||
      !target.host.startsWith(target.endpointId + ".") || !target.host.endsWith(".neon.tech") || target.port !== 5432) {
    throw new Error("invalid_neon_recovery_target");
  }

  const projectPath = "https://console.neon.tech/api/v2/projects/" + target.projectId;
  async function read(url: string, key?: string): Promise<Record<string, unknown>> {
    try {
      const response = await request(url, {method: "GET", redirect: "error", signal: AbortSignal.timeout(8_000),
        headers: {authorization: "Bearer " + apiKey, accept: "application/json"}});
      if (response.status !== 200 || response.redirected) throw new Error();
      const payload = await response.json();
      const value = key === undefined ? payload : payload?.[key];
      if (!record(value)) throw new Error();
      return value;
    } catch {
      throw new Error("neon_recovery_metadata_unavailable");
    }
  }

  const [project, branch, endpoint] = await Promise.all([
    read(projectPath, "project"),
    read(projectPath + "/branches/" + target.branchId, "branch"),
    read(projectPath + "/endpoints/" + target.endpointId, "endpoint"),
  ]);
  if (project.id !== target.projectId || project.org_id !== target.organizationId || project.pg_version !== 17 ||
      branch.id !== target.branchId || branch.project_id !== target.projectId ||
      branch.parent_id !== target.parentBranchId || branch.default !== false || branch.protected !== false ||
      branch.current_state !== "ready" || (branch.pending_state && branch.pending_state !== "ready") ||
      endpoint.id !== target.endpointId || endpoint.project_id !== target.projectId ||
      endpoint.branch_id !== target.branchId || endpoint.host !== target.host || endpoint.type !== "read_write" ||
      endpoint.disabled !== false) {
    throw new Error("neon_recovery_metadata_mismatch");
  }
  if (requireBranchExpiry) {
    const point = utcInstant(target.rehearsal?.restorePointUtc);
    const deletion = utcInstant(target.rehearsal?.firstDeletionUtc);
    const now = utcInstant(new Date().toISOString())!;
    if (!point || !deletion || point >= deletion || point !== utcInstant(branch.parent_timestamp) ||
        deletion > now) {
      throw new Error("recovery_neon_restore_point_mismatch");
    }
    const created = utcInstant(branch.created_at);
    const expires = utcInstant(branch.expires_at);
    if (!created || !expires || created > now || expires <= now) {
      throw new Error("recovery_neon_branch_expiry_invalid");
    }
    if (created <= deletion) throw new Error("recovery_neon_restore_point_mismatch");

    // Date.parse truncates sub-millisecond precision. Keep the full UTC time of day.
    const nextDay = new Date(Date.parse(created.slice(0, 10)) + 86_400_000);
    const deadline = nextDay.toISOString().slice(0, 10) + created.slice(10);
    if (expires > deadline) throw new Error("recovery_neon_branch_expiry_invalid");

    // Do not rely on the creation receipt alone. Capacity can drift before
    // reconnect or a replay commit. The endpoint list has no cursor contract.
    if (!record(project.settings) || !matchesQuota(project.settings.quota) ||
        !fixed(project.default_endpoint_settings) || !fixed(endpoint)) {
      throw new Error("recovery_neon_capacity_unconfirmed");
    }
    const list = await read(projectPath + "/endpoints");
    const endpoints = list.endpoints;
    if (Object.keys(list).length !== 1 || !Array.isArray(endpoints) || endpoints.length !== 2 ||
        !endpoints.every(e => record(e) && e.project_id === target.projectId && singleWriter(e)) ||
        !endpoints.some(e => e.id === target.endpointId && e.branch_id === target.branchId &&
          e.host === target.host && e.disabled === false) ||
        !endpoints.some(e => typeof e.id === "string" && /^ep-[a-z0-9-]{1,57}$/.test(e.id) &&
          e.id !== target.endpointId && e.branch_id === target.parentBranchId)) {
      throw new Error("recovery_neon_capacity_unconfirmed");
    }
  }
}
