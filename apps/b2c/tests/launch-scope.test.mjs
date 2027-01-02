import test from "node:test";
import assert from "node:assert/strict";
import {launchAdapter} from "../ops/recovery/launch-scope.mjs";

function fixture({role="viewer",distinct=true}={}) {
  const start=Date.UTC(2027,0,1);
  const now=start+72000000;
  const run="11111111-1111-4111-8111-111111111111";
  const lineage="22222222-2222-4222-8222-222222222222";
  const baseline=["existing-1","existing-2","existing-3","existing-4"];
  const job={kind:"neon",state:"RETIRING",run,owner_id:"org-synthetic",
    parent_ref:"actor",observer:"observer",creator:distinct?"creator":"actor",
    role,lineage,scope:"a".repeat(64),fence:"1",target:null,
    armed_proof:"b".repeat(64),reserved_at:new Date(start),created_at:null};
  const target={id:"target-1",org_id:job.owner_id,name:"unstandard-rehearsal-"+run.replaceAll("-",""),
    creator:job.creator,access:"ADMIN",pg_version:17,grant:distinct?"explicit":"creator",
    lineage,reservation:job.armed_proof,created_at:new Date(start+1000).toISOString()};
  const protectedRows=baseline.map(id=>({id,org_id:job.owner_id,name:id,
    access:role==="viewer"?"VIEWER":"NONE",sql:false,connectionString:false}));
  const auth={org:job.owner_id,identity:job.parent_ref,role,principal:"org_member",
    attested:true,shared:false,projectsComplete:true,adminProjects:[target.id]};
  const view={org:job.owner_id,identity:job.observer,subject:job.parent_ref,
    attested:true,readOnly:true,shared:false,activeComplete:true,recoverableComplete:true,
    active:[...protectedRows,target],recoverable:[]};
  const calls=[];
  const broker={inspect:async()=>auth,observer:{inventory:async()=>view},removeBound:async id=>{
    calls.push(id); view.active=view.active.filter(p=>p.id!==id); view.recoverable=[target];
    return {id,accepted:true};
  }};
  const guard={bind:async()=>true,sight:async()=>true,claim:async()=>true,held:async()=>true};
  return {job,baseline,target,protectedRows,auth,view,broker,guard,calls,clock:{now:()=>now,sleep:async()=>{}}};
}
const run=f=>launchAdapter(f.job,f.broker,f.baseline,f.clock).retire(f.guard);
for(const mode of [{role:"viewer",distinct:true},{role:"viewer",distinct:false},{role:"collaborator",distinct:true}]) {
  test(`${mode.role}: ${mode.distinct?"explicit project Admin, separate creator":"creator Admin"}`,async()=>{
    const f=fixture(mode);
    assert.match(await run(f),/^[a-f0-9]{64}$/);
    assert.deepEqual(f.calls,[f.target.id]);
  });
}
const rejected=[
  ["Viewer distinct creator without explicit grant",f=>f.target.grant="creator"],
  ["Viewer extra Admin target",f=>f.auth.adminProjects.push("existing-1")],
  ["Viewer protected project elevated",f=>f.protectedRows[0].access="ADMIN"],
  ["Viewer protected SQL enabled",f=>f.protectedRows[0].sql=true],
  ["Viewer protected connection string accessible",f=>f.protectedRows[0].connectionString=true],
  ["Viewer target not Admin",f=>f.target.access="EDITOR"],
  ["Viewer provider creator wrong",f=>f.target.creator="actor"],
  ["Observer equals actor",f=>f.job.observer=f.job.parent_ref],
  ["Observer equals creator",f=>f.job.observer=f.job.creator],
  ["Viewer extra active candidate",f=>f.view.active.push({...f.target,id:"target-2"})],
  ["Viewer baseline missing",f=>f.view.active.shift()],
  ["Viewer baseline name drift",f=>f.protectedRows[0].name=f.target.name],
];
for(const [name,edit] of rejected) test(name,async()=>{
  const f=fixture(); edit(f);
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
});
test("Viewer creator Admin must not be mislabelled explicit",async()=>{
  const f=fixture({distinct:false}); f.target.grant="explicit";
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
});
test("Collaborator cannot be creator",async()=>{
  const f=fixture({role:"collaborator",distinct:false});
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
});
test("Collaborator baseline must remain NONE",async()=>{
  const f=fixture({role:"collaborator"}); f.protectedRows[0].access="VIEWER";
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
});

test("trusted early retirement cannot race the original creation window",async()=>{
  const f=fixture(); const start=f.job.reserved_at.getTime();
  f.job.retirement_requested_at=new Date(start+1000);
  f.clock.now=()=>start+300000;
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
  f.clock.now=()=>start+300001;
  assert.match(await run(f),/^[a-f0-9]{64}$/);
  assert.deepEqual(f.calls,[f.target.id]);
});
test("no early retirement request retains ordinary 20-hour deadline",async()=>{
  const f=fixture(); f.clock.now=()=>f.job.reserved_at.getTime()+71999999;
  await assert.rejects(async()=>run(f)); assert.deepEqual(f.calls,[]);
});
test("future, pre-reservation and malformed retirement requests fail closed",async()=>{
  for(const make of [
    f=>new Date(f.clock.now()+1),
    f=>new Date(f.job.reserved_at.getTime()-1),
    ()=>new Date(NaN),
    ()=>"2027-01-01T00:00:01.000Z"
  ]) {
    const f=fixture(); f.job.retirement_requested_at=make(f);
    await assert.rejects(async()=>run(f),/invalid_launch_retirement_request/);
    assert.deepEqual(f.calls,[]);
  }
});
