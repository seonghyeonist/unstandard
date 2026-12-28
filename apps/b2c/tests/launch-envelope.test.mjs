import test from "node:test";
import assert from "node:assert/strict";
import {launchEnvelope,assertLaunchInitial,assertLaunchEndpoints,launchCostScenario} from "../ops/recovery/launch-envelope.mjs";

const start=Date.UTC(2026,11,25,5);
const reservation={plan:"launch",org:"org-fixture",run:"aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  lineage:"bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",proof:"c".repeat(64),
  protectedIds:["one","two","three","four"],start,deadline:start+86400000};
function fixture() {
  const {project:plan}=launchEnvelope(reservation);
  const project={...plan,id:"synthetic-fixture",created_at:new Date(start+1000).toISOString()};
  const root={id:"br-fixture",project_id:project.id,primary:true,default:true,name:"main",created_at:new Date(start+1000).toISOString(),
    annotations:plan.branch.annotations};
  const endpoint={id:"ep-fixture",created_at:new Date(start+1200).toISOString(),project_id:project.id,branch_id:root.id,type:"read_write",
    ...plan.default_endpoint_settings,group:{size:{min:1,max:1},allow_readable_secondaries:false,
      computes:[{role:"read_write",created_at:new Date(start+1200).toISOString()}]}};
  const annotationTime=new Date(start+1000).toISOString();
  const annotations={[root.id]:{object:{type:"console/branch",id:root.id},
    value:plan.branch.annotations,created_at:annotationTime,updated_at:annotationTime}};
  return {complete:true,plan:"launch",project,branches:[root],endpoints:[endpoint],annotations};
}
test("Launch synthetic envelope fixes quotas, PG17 and independent cleanup time",()=>{
  const {project}=launchEnvelope(reservation);
  assert.equal(project.org_id,reservation.org);
  assert.equal(project.name,"unstandard-rehearsal-"+reservation.run.replaceAll("-",""));
  assert.equal(project.pg_version,17);
  assert.equal(project.history_retention_seconds,86400);
  assert.deepEqual(project.settings.quota,{active_time_seconds:36000,compute_time_seconds:9000,
    written_data_bytes:1000000000,data_transfer_bytes:500000000,logical_size_bytes:256000000});
  assert.equal(project.default_endpoint_settings.autoscaling_limit_max_cu,0.25);
  assert.equal(project.store_passwords,false);
  for(const change of [{plan:"free"},{org:"other"},{protectedIds:["one","two","three","three"]},{protectedIds:["one","two","three",,]},
    {deadline:start+86400001},{deadline:start+300000},{proof:"bad"},
    {start:Date.UTC(2026,11,31,23),deadline:Date.UTC(2027,0,1,1)}])
    assert.throws(()=>launchEnvelope({...reservation,...change}),/invalid_launch_envelope/);
  const cost=launchCostScenario(reservation);
  assert.equal(cost.hardSpendCap,false);
  assert.ok(Math.abs(cost.storageIllustrationUSD-(0.512*0.35+0.20)*192/744)<1e-10);
  assert.ok(Math.abs(cost.quotaComputeUSD-0.265)<1e-8);
  assert.ok(Math.abs(cost.fixedTwoEndpointComputeUSD-1.272)<1e-8);
});
test("fresh Launch readback must independently match project, quota, root, and capacity",()=>{
  const good=fixture();
  assert.deepEqual(assertLaunchInitial(reservation,good),{projectId:"synthetic-fixture",
    rootBranchId:"br-fixture",endpointIds:["ep-fixture"]});
  for(const mutate of [
    v=>v.complete=false,v=>v.plan="free",v=>v.project.id="one",v=>v.project.org_id="org-other",
    v=>v.project.created_at=new Date(start-1).toISOString(),v=>v.project.pg_version=18,
    v=>v.project.created_at="2026-12-25T05:00:01",v=>v.branches[0].created_at="2026-12-25T05:00:01",
    v=>v.project.history_retention_seconds=604800,v=>v.project.store_passwords=true,
    v=>delete v.project.settings.quota,v=>v.project.settings.quota.compute_time_seconds=0,
    v=>v.project.default_endpoint_settings.autoscaling_limit_max_cu=8,
    v=>v.project.default_endpoint_settings.suspend_timeout_seconds=-1,
    v=>v.branches[0].parent_id="br-other",v=>v.branches[0].parent_id="",v=>v.annotations["br-fixture"].value.unstandard_reservation="d".repeat(64),
    v=>delete v.annotations["br-fixture"],v=>v.annotations["br-fixture"].updated_at=new Date(start+2000).toISOString(),
    v=>v.branches.push({...v.branches[0],id:"br-other"}),v=>v.endpoints[0].group.size.max=2,
    v=>v.endpoints[0].group.allow_readable_secondaries=true,v=>v.endpoints[0].group.computes.push({role:"read_only"}),v=>v.endpoints[0].type="read_only",
    v=>v.endpoints[0].autoscaling_limit_max_cu=1,v=>v.endpoints[0].project_id="other",
    v=>v.endpoints.push({...v.endpoints[0],id:"ep-other"})
  ]) {const f=fixture();mutate(f);assert.throws(()=>assertLaunchInitial(reservation,f),/launch_/);}
  const normalized=fixture();
  normalized.project.default_endpoint_settings.suspend_timeout_seconds=0;
  normalized.endpoints[0].suspend_timeout_seconds=0;
  assert.equal(assertLaunchInitial(reservation,normalized).projectId,"synthetic-fixture");
});
test("restore compute readback rejects replicas, duplicate branches, extra endpoints and unknown groups",()=>{
  const {project,branches,endpoints}=fixture();
  const restore={...endpoints[0],id:"ep-restore",branch_id:"br-restore",created_at:new Date(start+3600000).toISOString(),
    group:{...endpoints[0].group,computes:[{role:"read_write",created_at:new Date(start+3600000).toISOString()}]}};
  const ids=[branches[0].id,"br-restore"];
  assert.deepEqual(assertLaunchEndpoints(project.id,ids,[...endpoints,restore],"launch"),["ep-fixture","ep-restore"]);
  assert.throws(()=>assertLaunchEndpoints(project.id,ids,[...endpoints,restore],"free"),/launch_endpoint/);
  for(const bad of [[...endpoints],[...endpoints,{...restore,group:undefined}],
    [...endpoints,{...restore,id:"ep-fixture"}],[...endpoints,{...restore,branch_id:ids[0]}],
    [...endpoints,restore,{...restore,id:"ep-extra"}]])
    assert.throws(()=>assertLaunchEndpoints(project.id,ids,bad,"launch"),/launch_endpoint/);
});

test("initial endpoint must have its own UTC creation receipt in the five-minute reservation",()=>{
  for (const stamp of [undefined, null, "2026-12-25T05:00:00", new Date(start-1).toISOString(),
      new Date(start+300000).toISOString()]) {
    const f=fixture();
    f.endpoints[0].created_at=stamp;
    assert.throws(()=>assertLaunchInitial(reservation,f),/launch_endpoint_unconfirmed/);
  }
});

test("underlying initial compute binding must also have its own UTC creation receipt",()=>{
  for (const stamp of [undefined, null, "2026-12-25T05:00:00", "2026-12-25T05:00:00+09:00",
      new Date(start-1).toISOString(), new Date(start+300000).toISOString()]) {
    const f=fixture();
    f.endpoints[0].group.computes[0].created_at=stamp;
    assert.throws(()=>assertLaunchInitial(reservation,f),/launch_endpoint_unconfirmed/);
  }
  const f=fixture();
  // Provider timestamps can have only second precision or use a UTC offset.
  f.endpoints[0].group.computes[0].created_at="2026-12-25T05:00:02+00:00";
  assert.equal(assertLaunchInitial(reservation,f).projectId,"synthetic-fixture");
});
