// Boundary for a separately authenticated Viewer broker. Never accept an org key.
// This module has no network credentials. The broker must prove member permissions
// and complete active + recoverable inventory before enabling this adapter.
import {expireNeon} from "./expire-neon.mjs";
import {createHash} from "node:crypto";

export function launchAdapter(job,broker,baseline,clock) {
  const run=job.run.replaceAll("-",""), org=job.owner_id, start=+job.reserved_at;
  if (job.kind!=="neon" || !Array.isArray(baseline) || !baseline.length ||
      new Set(baseline).size!==baseline.length || baseline.some(id=>!/^[-a-z0-9]{1,60}$/.test(id)))
    throw Error("invalid_launch_baseline");
  const expected="unstandard-rehearsal-"+run;
  return {async retire(guard) {
    let pinned=job.target, created=job.created_at?.getTime();
    async function inventory() {
      const view=await broker.inspect();
      if (view.org!==org || view.role!=="viewer" || view.identity!==job.parent_ref ||
          view.complete!==true || !Array.isArray(view.active) || !Array.isArray(view.recoverable))
        throw Error("launch_scope_unconfirmed");
      const all=view.active.concat(view.recoverable);
      if (all.some(p=>p.org_id!==org) || all.length!==new Set(all.map(p=>p.id)).size ||
          !baseline.every(id=>view.active.some(p=>p.id===id && p.access==="VIEWER" && p.name!==expected)))
        throw Error("launch_baseline_changed");
      const candidates=all.filter(p=>!baseline.includes(p.id));
      if (candidates.length!==1) throw Error("ambiguous_launch_target");
      const [p]=candidates;
      if (p.name!==expected || p.creator!==view.identity || p.access!=="ADMIN" ||
          p.lineage!==job.lineage || (pinned && (p.id!==pinned ||
          (created!==undefined && Date.parse(p.created_at)!==created))))
        throw Error("unsafe_launch_target");
      return {active:view.active.includes(p)?[p]:[],recoverable:view.recoverable.includes(p)?[p]:[],complete:true};
    }
    const result=await expireNeon({org,run,start,createBy:start+300000,due:start+72000000},{
      org,run,inventory,
      async bindOnce(_,id) {
        if (!pinned) {
          const snapshot=await inventory();
          const p=snapshot.active[0]??snapshot.recoverable[0];
          if (p.id!==id || p.pg_version!==17) throw Error("target_changed");
          await guard.bind(id,new Date(p.created_at));
          pinned=id;
          created=Date.parse(p.created_at);
        }
        return pinned;
      },
      async removeBound(_,id) {
        const {active:[p]}=await inventory();
        if (!p || p.id!==id || pinned!==id || p.pg_version!==17 || !await guard.held(id))
          throw Error("lost_neon_lease");
        await broker.removeBound(id);
      },
    },clock);
    if (result.state!=="recoverable") throw Error("unconfirmed_neon_retirement");
    return createHash("sha256").update(JSON.stringify([job.run,job.fence,job.scope,result])).digest("hex");
  }};
}
