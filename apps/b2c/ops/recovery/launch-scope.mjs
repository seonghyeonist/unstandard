// Synthetic contract only. No network authority. SQL still refuses Neon arm.
// The trusted reservation fixes both identities, the creator and the role BEFORE
// provisioning. A Viewer may be the creator or an explicitly granted project Admin.
// A Collaborator may only be a distinct, explicitly granted project Admin.
// Observer supplies metadata and effective permission attestations
// for the named member, without opening baseline DBs or retrieving their URLs.
import {expireNeon} from "./expire-neon.mjs";
import {createHash} from "node:crypto";

const matches=(value,pattern)=>typeof value==="string" && pattern.test(value);
const project=id=>matches(id,/^[a-z0-9-]{1,60}$/);
const member=id=>matches(id,/^[a-z0-9-]{1,80}$/);
const uuid=id=>matches(id,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const digest=id=>matches(id,/^[a-f0-9]{64}$/);

export function launchAdapter(job,broker,baseline,clock) {
  const {run:rid,owner_id:org,parent_ref:actor,observer,creator,role,lineage,scope,
    fence,target,armed_proof:proof}=job;
  const start=job.reserved_at?.getTime(), created=job.created_at?.getTime();
  const requested=job.retirement_requested_at;
  const ordinaryDue=start+72000000, createBy=start+300000;
  const requestTime=requested==null?null:requested instanceof Date?requested.getTime():NaN;
  const now=clock?.now??Date.now;
  const observedAt=now();
  // The scheduler's trusted, persisted retirement request can advance the
  // 20-hour sweep, never the 5-minute create window or its fence.
  if (!Number.isSafeInteger(observedAt) ||
      (requestTime!==null&&(!Number.isSafeInteger(requestTime)||requestTime<start||
        requestTime>observedAt))) throw Error("invalid_launch_retirement_request");
  const due=requestTime===null?ordinaryDue:Math.min(ordinaryDue,Math.max(requestTime,createBy+1));
  if (job.kind!=="neon" || job.state!=="RETIRING" || !digest(proof) || !digest(scope) ||
      !uuid(rid) || !uuid(lineage) || !Number.isSafeInteger(start) ||
      !(typeof fence==="string" || Number.isSafeInteger(fence)) || !/^[1-9][0-9]*$/.test(fence) ||
      !member(actor) || !member(observer) || !member(creator) || [actor,creator].includes(observer) ||
      !(role==="viewer" || (role==="collaborator" && creator!==actor)))
    throw Error("invalid_launch_reservation");
  if (!Array.isArray(baseline) || baseline.length!==4 || new Set(baseline).size!==4 ||
      !Array.from(baseline).every(project)) throw Error("invalid_launch_baseline");
  const protectedIds=new Set(baseline);
  if (!(target===null && job.created_at===null) &&
      (!project(target) || protectedIds.has(target) || !Number.isSafeInteger(created) ||
       created<start || created>=start+300000)) throw Error("invalid_launch_binding");
  const run=rid.replaceAll("-",""), expected="unstandard-rehearsal-"+run;
  const inspect=broker.inspect.bind(broker), observe=broker.observer.inventory.bind(broker.observer);
  const remove=broker.removeBound.bind(broker);
  return Object.freeze({async retire(guard) {
    let pinned=target, stamp=created;
    // Pin the first observation even across the lost-create re-read before CAS.
    let first, sighted=false, acknowledged=false;
    async function inventory() {
      const auth=structuredClone(await inspect());
      if (auth.org!==org || auth.identity!==actor || auth.role!==role ||
          auth.principal!=="org_member" || auth.attested!==true || auth.shared!==false ||
          auth.projectsComplete!==true || !Array.isArray(auth.adminProjects) ||
          auth.adminProjects.length!==1) throw Error("launch_scope_unconfirmed");
      const view=structuredClone(await observe());
      if (view.org!==org || view.identity!==observer || view.subject!==actor ||
          view.attested!==true || view.readOnly!==true || view.shared!==false ||
          view.activeComplete!==true || view.recoverableComplete!==true ||
          !Array.isArray(view.active) || !Array.isArray(view.recoverable))
        throw Error("launch_inventory_unconfirmed");
      const all=[...view.active,...view.recoverable];
      if (all.some(p=>p.org_id!==org || !project(p.id)) || all.length!==new Set(all.map(p=>p.id)).size ||
          [...protectedIds].some(id=>!view.active.some(p=>p.id===id &&
            p.access===(role==="viewer"?"VIEWER":"NONE") && p.sql===false &&
            p.connectionString===false && p.name!==expected)))
        throw Error("launch_baseline_changed");
      const candidates=all.filter(p=>!protectedIds.has(p.id));
      if (candidates.length!==1) throw Error("ambiguous_launch_target");
      const [p]=candidates, time=Date.parse(p.created_at);
      if (p.name!==expected || p.creator!==creator || p.access!=="ADMIN" || p.pg_version!==17 ||
          p.grant!==(creator===actor?"creator":"explicit") || auth.adminProjects[0]!==p.id ||
          p.lineage!==lineage || p.reservation!==proof || typeof p.created_at!=="string" ||
          !(time>=start && time<start+300000) || new Date(time).toISOString()!==p.created_at ||
          (pinned!==null && (p.id!==pinned || time!==stamp)) ||
          (first && (p.id!==first.id || time!==first.time))) throw Error("unsafe_launch_target");
      // A recoverable row alone cannot prove a prior active sighting. A
      // restarted runner needs separate durable evidence, not a guessed bind.
      if(view.recoverable.includes(p)&&!sighted)throw Error("launch_sighting_unconfirmed");
      first??={id:p.id,time};
      return {active:view.active.includes(p)?[p]:[],recoverable:view.recoverable.includes(p)?[p]:[],complete:true};
    }
    const result=await expireNeon({org,run,start,createBy,due},{
      org,run,inventory,singleAttempt:true,
      async bindOnce(_,id) {
        if (pinned===null) {
          await inventory();
          if(await guard.bind(id,new Date(first.time))!==true)throw Error("launch_binding_unconfirmed");
          pinned=id;
          stamp=first.time;
        }
        return pinned;
      },
      async removeBound(_,id) {
        const {active:[p]}=await inventory();
        if (!p || p.id!==id || pinned!==id)throw Error("lost_neon_lease");
        // The broker must commit the fenced sighting before returning.
        // control.sql deliberately refuses Neon arm/sight for now.
        if(await guard.sight(id)!==true)throw Error("launch_sighting_unconfirmed");
        // Durable unique (provider, org, id), independent of fence changes.
        // Only a confirmed synchronous COMMIT grants a single attempt.
        if(await guard.claim(Object.freeze({provider:"neon",org,id,createdAt:p.created_at,
          run:rid,scope,proof,fence,lineage}))!==true)throw Error("launch_claim_unconfirmed");
        if(await guard.held(id)!==true)throw Error("lost_neon_lease");
        sighted=true;
        // Unknown replies allow inventory reconciliation only, never reissue.
        const reply=await remove(id);
        acknowledged=reply?.accepted===true&&reply.id===id;
      },
    },clock);
    if (!acknowledged || result.state!=="recoverable" || await guard.held(pinned)!==true)
      throw Error("unconfirmed_neon_retirement");
    return createHash("sha256").update(JSON.stringify([rid,fence,scope,proof,actor,observer,creator,
      role,lineage,org,[...protectedIds].sort(),stamp,result])).digest("hex");
  }});
}
