import type {RecoveryTarget} from "./recovery-target.mts";

export type NeonRecoveryTarget = RecoveryTarget & {
  organizationId: string;
  projectId: string;
  branchId: string;
  parentBranchId: string;
  endpointId: string;
};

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
  async function read(url: string, key: string): Promise<Record<string, unknown>> {
    try {
      const response = await request(url, {method: "GET", redirect: "error", signal: AbortSignal.timeout(8_000),
        headers: {authorization: "Bearer " + apiKey, accept: "application/json"}});
      if (!response.ok) throw new Error();
      const payload = await response.json();
      const value = payload?.[key];
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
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
    const created = typeof branch.created_at === "string" ? Date.parse(branch.created_at) : NaN;
    const expires = typeof branch.expires_at === "string" ? Date.parse(branch.expires_at) : NaN;
    if (!(created <= Date.now() && expires > Date.now() && expires - created <= 86_400_000)) {
      throw new Error("recovery_neon_branch_expiry_invalid");
    }
  }
}
