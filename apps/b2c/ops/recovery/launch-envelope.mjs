// Pure, inert Launch pilot envelope. No network calls, key input, or authorization.
// Provider schemas: https://neon.com/docs/reference/api/projects/create-project.md
// https://neon.com/docs/guides/consumption-limits
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest=/^[a-f0-9]{64}$/;
const id=/^[a-z0-9-]{1,60}$/;
const valid=(v,p)=>typeof v==="string" && p.test(v);
const utcMonth=t=>new Date(t).toISOString().slice(0,7);
function utcStamp(value) {
  if (typeof value!=="string") return NaN;
  const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?(?:Z|\+00:00)$/.exec(value);
  if (!m) return NaN;
  const time=Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,19)===m[1] ? time : NaN;
}
export const inCreation=(value,start)=>{
  const time=utcStamp(value);
  return time>=start && time<start+300000;
};
const quotas=Object.freeze({
  active_time_seconds:36000, compute_time_seconds:9000,
  written_data_bytes:1000000000, data_transfer_bytes:500000000, logical_size_bytes:256000000,
});
const endpointDefaults=Object.freeze({
  autoscaling_limit_min_cu:0.25, autoscaling_limit_max_cu:0.25, suspend_timeout_seconds:300,
});
const defaultRegion="aws-us-east-2";
const oneDay=86400000;
const retiredDays=7; // Cost scenario only; billing of recoverable storage is unconfirmed.
const monthDays=30; // Conservative estimate; not an invoice or spend guarantee.

export function launchEnvelope(reservation) {
  const {org,run,lineage,proof,protectedIds,start,deadline,plan}=reservation??{};
  if (plan!=="launch" || !valid(org,/^org-[a-z0-9-]{1,56}$/) || !valid(run,uuid) || !valid(lineage,uuid) ||
      !valid(proof,digest) || !Array.isArray(protectedIds) || protectedIds.length!==4 ||
      new Set(protectedIds).size!==4 || !Array.from(protectedIds).every(x=>valid(x,id)) ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(deadline) || start<0 ||
      !Number.isFinite(new Date(start).getTime()) || !Number.isFinite(new Date(deadline).getTime()) ||
      !(deadline>start+300000 && deadline<=start+oneDay) ||
      utcMonth(start)!==utcMonth(deadline)) throw Error("invalid_launch_envelope");
  const marker=run.replaceAll("-","");
  const annotations={unstandard_run:marker,unstandard_lineage:lineage,unstandard_reservation:proof};
  return {project:{
    org_id:org, name:"unstandard-rehearsal-"+marker, region_id:defaultRegion,
    pg_version:17, history_retention_seconds:86400, store_passwords:false,
    settings:{quota:{...quotas}},
    default_endpoint_settings:{...endpointDefaults},
    branch:{name:"main",database_name:"unstandard_b2c",role_name:"synthetic_owner",annotations}
  }};
}
const fixed=values=>values?.autoscaling_limit_min_cu===0.25 &&
  values?.autoscaling_limit_max_cu===0.25 && [0,300].includes(values?.suspend_timeout_seconds);
const matchesQuota=value=>Object.entries(quotas).every(([k,v])=>value?.[k]===v);

// The caller must obtain a complete, independent, metadata-only project/branch/endpoint
// readback using the intended scoped principal. These flags do not create that proof.
// Initial root must be fresh and no other branch/endpoint can be present before first seed.
export function assertLaunchInitial(reservation, readback) {
  const expected=launchEnvelope(reservation).project;
  const {project:p,branches,endpoints,annotations,complete,plan}=readback??{};
  if (plan!=="launch" || complete!==true || !p || !valid(p.id,id) || reservation.protectedIds.includes(p.id) ||
      p.org_id!==expected.org_id || p.name!==expected.name || p.region_id!==expected.region_id ||
      p.pg_version!==17 || p.history_retention_seconds!==86400 || p.store_passwords!==false ||
      !matchesQuota(p.settings?.quota) || !fixed(p.default_endpoint_settings)) throw Error("launch_envelope_drift");
  if (!inCreation(p.created_at,reservation.start))
    throw Error("launch_envelope_created_at");
  if (!Array.isArray(branches) || branches.length!==1) throw Error("launch_root_unconfirmed");
  const [root]=branches;
  if (!valid(root?.id,/^br-[a-z0-9-]+$/) || root.project_id!==p.id || root.name!=="main" ||
      root.primary!==true || root.default!==true || (root.parent_id!==undefined && root.parent_id!==null) ||
      !inCreation(root.created_at,reservation.start))
    throw Error("launch_root_unconfirmed");
  // List branches returns annotations separately, keyed by branch ID.
  const annotation=annotations?.[root.id];
  if (annotation?.object?.type!=="console/branch" || annotation.object.id!==root.id ||
      !inCreation(annotation.created_at,reservation.start) ||
      annotation.updated_at!==annotation.created_at ||
      !Object.entries(expected.branch.annotations).every(([k,v])=>annotation.value?.[k]===v))
    throw Error("launch_root_annotation_unconfirmed");
  // A marker is mutable and never proves provenance. Require the separate signed
  // create receipt, creator/permissions and SQL zero-data seed evidence elsewhere.
  const endpointIds=assertLaunchEndpoints(p.id,[root.id],endpoints,plan);
  // Both the initial endpoint and its underlying compute binding must be fresh.
  // A later restore uses assertLaunchEndpoints with its own provenance check.
  if (endpointIds.length!==1 || !inCreation(endpoints[0].created_at,reservation.start) ||
      !inCreation(endpoints[0].group.computes[0].created_at,reservation.start)) throw Error("launch_endpoint_unconfirmed");
  return {projectId:p.id,rootBranchId:root.id,endpointIds};
}

// Apply again after restore; at most two independently enumerated branches and computes.
// Excluding availability groups/replicas avoids hidden capacity beyond the endpoint count.
export function assertLaunchEndpoints(projectId,branchIds,endpoints,verifiedPlan) {
  if (verifiedPlan!=="launch" || !valid(projectId,id) || !Array.isArray(branchIds) || branchIds.length<1 || branchIds.length>2 ||
      new Set(branchIds).size!==branchIds.length || !Array.from(branchIds).every(v=>valid(v,/^br-[a-z0-9-]+$/)) ||
      !Array.isArray(endpoints) || endpoints.length!==branchIds.length ||
      endpoints.length!==new Set(endpoints.map(e=>e?.id)).size ||
      endpoints.length!==new Set(endpoints.map(e=>e?.branch_id)).size)
    throw Error("launch_endpoint_unconfirmed");
  for (const e of endpoints) {
    if (!valid(e?.id,/^ep-[a-z0-9-]+$/) || e.project_id!==projectId || !branchIds.includes(e.branch_id) ||
        e.type!=="read_write" || !fixed(e) || e.group?.size?.min!==1 ||
        e.group?.size?.max!==1 || e.group?.allow_readable_secondaries!==false ||
        !Array.isArray(e.group?.computes) || e.group.computes.length!==1 ||
        e.group.computes[0]?.role!=="read_write")
      throw Error("launch_endpoint_unconfirmed");
  }
  return endpoints.map(e=>e.id);
}

// Nominal quota compute and time-window fallback. Storage/history are illustrative
// scenarios, not hard bounds: quota telemetry lags; bytes are not invoiced WAL units;
// project recovery can retain storage and billing is not independently confirmed.
export function launchCostScenario(reservation) {
  launchEnvelope(reservation);
  const hours=(reservation.deadline-reservation.start)/3600000;
  const rate=0.106;
  const quotaCompute=quotas.compute_time_seconds/3600*rate;
  const fixedTwoEndpointCompute=2*0.25*hours*rate;
  const storageScenario=(2*quotas.logical_size_bytes/1e9*0.35+1*0.20)*
    (hours/24+retiredDays)/monthDays;
  return {quotaComputeUSD:quotaCompute, fixedTwoEndpointComputeUSD:fixedTwoEndpointCompute,
    storageIllustrationUSD:storageScenario, hardSpendCap:false, excludesTaxesAndOtherProviders:true};
}
