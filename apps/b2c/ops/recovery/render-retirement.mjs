import {createHash} from "node:crypto";

const existingWorkspace = "b2516bae86f34b64b6181e62495bc8311b01506a4e06ad46a90d0dd1abf48516";
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

export function renderAdapter(job, workspace, key, request = fetch) {
  if (!key || workspace !== job.owner_id || createHash("sha256").update(workspace).digest("hex") === existingWorkspace ||
      !/^tea-[a-z0-9]{8,50}$/.test(workspace) || !["service","postgres"].includes(job.kind))
    throw Error("unsafe_workspace");
  const db = job.kind === "postgres";
  const path = db ? "postgres" : "services";
  const prefix = db ? /^dpg-[a-z0-9-]+$/ : /^(srv|crn)-[a-z0-9]+$/;
  async function call(suffix,method="GET") {
    return request("https://api.render.com/v1/"+suffix,{method,redirect:"error",
      headers:{authorization:"Bearer "+key,accept:"application/json"},signal:AbortSignal.timeout(7000)});
  }
  async function detail(id) {
    if (!prefix.test(id)) throw Error("invalid_id");
    const response = await call(path+"/"+id);
    if (response.status === 404) return null;
    if (response.status !== 200) throw Error("detail_failed");
    const data = await response.json();
    if (data?.id !== id) throw Error("id_mismatch");
    return data;
  }
  return {
    async list() {
      const owner = await call("owners/"+workspace);
      if (owner.status !== 200 || (await owner.json())?.id !== workspace) throw Error("owner_unconfirmed");
      const params = new URLSearchParams({ownerId:workspace,limit:"100"});
      if (!db) params.set("includePreviews","true");
      const response = await call(path+"?"+params);
      if (response.status !== 200) throw Error("inventory_unavailable");
      const rows = await response.json();
      // Synthetic workspace only. A full page may be truncated and is never authoritative.
      if (!Array.isArray(rows) || rows.length>=100) throw Error("incomplete_inventory");
      return rows.map(row => {
        const item = row?.[job.kind];
        if (!prefix.test(item?.id) || typeof item?.name !== "string" ||
            (db ? item.owner?.id : item.ownerId) !== workspace) throw Error("inventory_scope");
        return item;
      });
    },
    detail,
    async remove(id) {
      if (!prefix.test(id)) throw Error("invalid_id");
      const response = await call(path+"/"+id,"DELETE");
      if (response.status !== 204 && response.status !== 202) throw Error("delete_unconfirmed");
    },
  };
}

// Accept only a complete workspace view, then cross-check the exact ID independently.
// A missing POST response never permits another create or an empty-list success.
export async function reconcile(job, provider, guard, wait = sleep) {
  const name = "unstandard-rehearsal-"+job.run.replaceAll("-","");
  const start = job.reserved_at.getTime();
  let id = job.target, created = job.created_at?.getTime(), absent = 0;
  const validate = item => {
    const time = Date.parse(item?.createdAt);
    if (!item?.id || item.name !== name || (id && id !== item.id) ||
        (job.kind === "postgres" ? item.owner?.id : item.ownerId) !== job.owner_id ||
        item.environmentId !== job.parent_ref || !(time>=start && time<start+300000) ||
        (created !== undefined && time !== created)) throw Error("target_mismatch");
    return time;
  };
  let attempted = false;
  for (let probe=0; probe<4; probe++) {
    if (probe) await wait(1500);
    const hits = (await provider.list()).filter(item => item.name === name || item.id === id);
    if (hits.length>1 || (!hits.length && !id)) throw Error("ambiguous_inventory");
    if (!hits.length) {
      if (await provider.detail(id) !== null) throw Error("inconsistent_inventory");
      if (!attempted && (!job.provider_seen_at || !Number.isFinite(created))) throw Error("target_never_observed");
      if (++absent===2) return digest([job.run,job.scope,job.fence,id,created,"absent-twice"]);
      continue;
    }
    absent = 0;
    created = validate(hits[0]);
    id = hits[0].id;
    validate(await provider.detail(id));
    if (!job.target && !attempted) await guard.bind(id,new Date(created));
    if (!attempted) {
      await guard.sight(id);
      if (await guard.held(id)!==true) throw Error("lost_fence");
      attempted = true;
      // Never immediately repeat DELETE after ambiguous transport or 503.
      try { await provider.remove(id); } catch { /* independent reads decide */ }
    }
  }
  throw Error("retirement_unconfirmed");
}

export async function tick(client, makeAdapter, alert, wait = sleep) {
  const due = await client.query(`select run from control.jobs where state in ('ARMED','CREATED','RETIRING')
    and (next_try<=clock_timestamp() or control.effective_retirement_deadline(reserved_at)<=clock_timestamp())
    order by next_try`);
  let failed = 0;
  for (const {run} of due.rows) {
    const job = (await client.query("select * from control.claim($1)",[run])).rows[0];
    const breached = await client.query("select 1 from control.history where run=$1 and event='BREACH'",[run]);
    if (breached.rowCount) { failed++; alert("retirement_over_24h"); }
    if (!job) continue;
    let proof = null;
    const guard = {
      bind: (id,t) => client.query("select control.bind_target($1,$2,$3,$4,$5,$6)",
        [run,job.scope,job.lineage,id,t,job.fence]),
      sight: id => client.query("select control.sight($1,$2,$3)",[run,job.fence,id]),
      held: async id => (await client.query("select control.held($1,$2,$3) as ok",[run,job.fence,id])).rows[0]?.ok === true,
    };
    try {
      const adapter = makeAdapter(job);
      proof = job.kind === "neon" ? await adapter.retire(guard) : await reconcile(job,adapter,guard,wait);
    } catch { failed++; alert("retirement_retry"); }
    try { await client.query("select control.finish_round($1,$2,$3)",[run,job.fence,proof]); }
    catch { failed++; alert("round_unconfirmed"); }
  }
  return failed;
}
