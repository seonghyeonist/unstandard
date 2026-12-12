// Called by an independent scheduler with a trusted, pre-registered lease.
// The issuer must restrict this capability to an empty synthetic organization.
// No organization credentials or caller-selected URLs enter this module.
export async function expireNeon(lease, authority, {
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const {run, org, start, createBy, due} = lease;
  if (typeof run !== "string" || !/^[a-f0-9]{32}$/.test(run) ||
      typeof org !== "string" || !/^org-[a-z0-9-]{1,56}$/.test(org) ||
      ![start, createBy, due].every(Number.isSafeInteger) ||
      !(start < createBy && createBy < due && due <= start + 20 * 3600000) ||
      authority.org !== org || authority.run !== run) throw Error("invalid_neon_lease");
  const current = now();
  if (!Number.isSafeInteger(current)) throw Error("invalid_neon_clock");
  if (current < due) return {state: "not_due"};
  const name = "unstandard-rehearsal-" + run;
  let pinned;
  let confirmations = 0;
  let attempts = 0;
  for (let i = 0; i < 12; i++) {
    if (i) await sleep(5000);
    // Complete, authenticated active and recoverable lists. Never infer
    // deletion from an empty result, a 404, or the DELETE response itself.
    const {active, recoverable, complete} = await authority.inventory();
    if (complete !== true || !Array.isArray(active) || !Array.isArray(recoverable) ||
        active.length + recoverable.length > 1) throw Error("unsafe_neon_inventory");
    const project = active[0] ?? recoverable[0];
    if (!project) { confirmations = 0; continue; }
    const created = Date.parse(project.created_at);
    if (project.org_id !== org || project.name !== name || project.pg_version !== 17 ||
        typeof project.id !== "string" || !/^[a-z0-9-]{1,60}$/.test(project.id) ||
        !(created >= start && created < createBy) || (pinned && pinned !== project.id)) {
      throw Error("unsafe_neon_target");
    }
    // Durable compare-and-set must also survive a scheduler restart.
    pinned ??= await authority.bindOnce(run, project.id);
    if (pinned !== project.id) throw Error("neon_binding_conflict");
    if (!active.length) {
      if (++confirmations === 2) return {state: "recoverable", id: pinned, attempts};
      continue;
    }
    confirmations = 0;
    if (attempts < 3 && i >= attempts * 3) {
      attempts++;
      try { await authority.removeBound(run, pinned); }
      catch (error) { if (error?.code !== "outcome_unknown") throw error; }
    }
  }
  throw Error("neon_retirement_unverified");
}

// Trusted scheduler only. The organization key must be provider-scoped to
// a dedicated synthetic organization. Never deploy this in the product.
export function neonAuthority({org, run, organizationKey, bindings}, request = fetch) {
  if (!organizationKey || typeof organizationKey !== "string") throw Error("missing_neon_key");
  const base = "https://console.neon.tech/api/v2/projects";
  async function call(url, method) {
    let response;
    try {
      response = await request(url, {method, redirect: "manual", signal: AbortSignal.timeout(8000),
        headers: {authorization: "Bearer " + organizationKey, accept: "application/json"}});
    } catch {
      if (method === "DELETE") throw Object.assign(Error("delete_unknown"), {code: "outcome_unknown"});
      throw Error("neon_inventory_unavailable");
    }
    if (method === "DELETE" && (response.status >= 500 || response.status === 429)) {
      throw Object.assign(Error("delete_unknown"), {code: "outcome_unknown"});
    }
    if (!response.ok) throw Error("neon_http_" + response.status);
    return response;
  }
  async function read(recoverable) {
    const params = new URLSearchParams({org_id: org, limit: "2", recoverable: String(recoverable)});
    const data = await (await call(base + "?" + params, "GET")).json();
    for (const missing of [data.unavailable_project_ids, data.unavailable]) {
      if (missing !== undefined && (!Array.isArray(missing) || missing.length > 0)) {
        throw Error("incomplete_neon_inventory");
      }
    }
    if (!Array.isArray(data.projects) || data.projects.length >= 2 || data.pagination?.cursor) {
      throw Error("unsafe_neon_inventory");
    }
    return data.projects;
  }
  let bound;
  return {
    org, run,
    async inventory() {
      const active = await read(false);
      const recoverable = await read(true);
      return {active, recoverable, complete: true};
    },
    async bindOnce(id, project) {
      if (id !== run) throw Error("neon_binding_conflict");
      bound = await bindings.bindOnce(org, run, project);
      return bound;
    },
    async removeBound(id, project) {
      if (id !== run || !bound || bound !== project || !/^[a-z0-9-]{1,60}$/.test(project) ||
          await bindings.lookup(org, run) !== project) throw Error("neon_binding_conflict");
      await call(base + "/" + project, "DELETE");
    },
  };
}
