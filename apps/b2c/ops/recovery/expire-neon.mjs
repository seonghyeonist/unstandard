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
  const limit = authority.singleAttempt === true ? 1 : 3;
  let attempts = 0;
  // At most 11 × 4 list requests and 3 deletes per alarm.
  for (let i = 0; i < 11; i++) {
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
    if (attempts < limit && i >= attempts * 3) {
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
  // An org key selects its own organization, regardless of the query filter.
  // Authenticate before reading even an empty project list. Repeat in each alarm.
  let verified = false;
  async function metadata(path) {
    const response = await call(new URL("/api/v2/" + path, base).href, "GET");
    if (response.status !== 200) throw Error("unconfirmed_neon_identity");
    return response.json();
  }
  async function verifyScope() {
    if (!/^org-[a-z0-9-]{1,56}$/.test(org) || !/^[a-f0-9]{32}$/.test(run) ||
        (await metadata("auth"))?.auth_method !== "api_key_org") {
      throw Error("invalid_neon_key_scope");
    }
    const {organizations} = await metadata("users/me/organizations");
    const owner = organizations?.[0];
    if (!Array.isArray(organizations) || organizations.length !== 1 || owner?.id !== org ||
        typeof owner.name !== "string" || !/^unstandard-synthetic-[0-9]{8}-[a-f0-9]{32}$/.test(owner.name) ||
        !owner.name.endsWith("-" + run) ||
        (!bindings && owner.plan !== "free")) throw Error("invalid_neon_organization");
    // Before provisioning there must be one dedicated, non-project key.
    // Later key rotation must not strand an already armed deletion.
    if (!bindings) {
      const keys = await metadata("organizations/" + org + "/api_keys");
      if (!Array.isArray(keys) || keys.length !== 1 || !Number.isSafeInteger(keys[0]?.id) ||
          keys[0].id <= 0 || keys[0].project_id !== undefined) throw Error("invalid_neon_key_scope");
    }
    verified = true;
  }
  async function read(recoverable) {
    const params = new URLSearchParams({org_id: org, limit: "2", recoverable: String(recoverable)});
    const projects = [];
    // A cursor marks the last row, even if that was the only project.
    // A singleton may have one trailing empty page. Never skip a cursor.
    for (let page = 0; page < 2; page++) {
      const response = await call(base + "?" + params, "GET");
      if (response.status !== 200) throw Error("incomplete_neon_inventory");
      const data = await response.json();
      for (const missing of [data.unavailable_project_ids, data.unavailable]) {
        if (missing !== undefined && (!Array.isArray(missing) || missing.length > 0)) {
          throw Error("incomplete_neon_inventory");
        }
      }
      if (!Array.isArray(data.projects) || projects.length + data.projects.length >= 2) {
        throw Error("unsafe_neon_inventory");
      }
      projects.push(...data.projects);
      if (data.pagination === undefined) return projects;
      const cursor = data.pagination?.cursor;
      const previous = params.get("cursor");
      if (typeof cursor !== "string") throw Error("incomplete_neon_inventory");
      // The official GET /projects contract includes the same cursor on the
      // terminal empty page. A changed cursor or repeated nonempty page is unsafe.
      if (!data.projects.length) {
        if (cursor !== (previous ?? "")) throw Error("incomplete_neon_inventory");
        return projects;
      }
      if (!cursor || cursor === previous) throw Error("incomplete_neon_inventory");
      params.set("cursor", cursor);
    }
    throw Error("incomplete_neon_inventory");
  }
  let bound;
  return {
    org, run,
    async inventory() {
      if (!verified) await verifyScope();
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
