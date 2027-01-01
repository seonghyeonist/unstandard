import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {reconcile,renderAdapter} from "../ops/recovery/render-retirement.mjs";
import {launchAdapter} from "../ops/recovery/launch-scope.mjs";
import {mailClaim} from "../scripts/control-client.mts";

const run=randomUUID(), lineage=randomUUID(), start=Date.now()-72001000;
const job={run,lineage,scope:"b".repeat(64),reserved_at:new Date(start),kind:"service",
  owner_id:"tea-abcdefghij",parent_ref:"evm-abcdefghij",target:null,fence:1};
const item={id:"srv-aaaaaaaa",ownerId:job.owner_id,environmentId:job.parent_ref,
  createdAt:new Date(start+500).toISOString(),name:"unstandard-rehearsal-"+run.replaceAll("-","")};
const wait=async()=>{};
const guard={held:async()=>true,bind:async()=>true,sight:async()=>true,claim:async()=>true};

test("Render lost create and delete responses require durable binding, list and detail twice",async()=>{
  let deleted=false,bound=false,reads=0;
  const adapter=renderAdapter(job,job.owner_id,"fixture",async (url,options)=>{
    assert.equal(options.redirect,"error");
    if(url.endsWith("/owners/"+job.owner_id)) return Response.json({id:job.owner_id});
    if(url.includes("/services?")) return Response.json(deleted?[]:[{service:item}]);
    assert.ok(url.endsWith("/services/"+item.id));
    if(options.method==="DELETE") {
      assert.ok(bound);
      deleted=true;
      throw Error("response lost");
    }
    if(deleted) reads++;
    return deleted?new Response(null,{status:404}):Response.json(item);
  });
  assert.match(await reconcile(job,adapter,{...guard,bind:async id=>{bound=id===item.id;}},wait),/^[0-9a-f]{64}$/);
  assert.equal(reads,2);
});

test("Render rejects wrong identity, lineage, time, duplicates, stale leases and unclear inventory",async()=>{
  let mutations=0;
  const provider={list:async()=>[item],detail:async()=>item,remove:async()=>{mutations++;}};
  for(const patch of [{id:"srv-wrong"},{name:"old"},{ownerId:"other"},{environmentId:"other"},
    {createdAt:new Date(start-1).toISOString()},{createdAt:new Date(start+300000).toISOString()}])
    await assert.rejects(reconcile(job,{...provider,detail:async()=>({...item,...patch})},guard,wait));
  for(const results of [[],[item,item]]) await assert.rejects(reconcile(job,{...provider,list:async()=>results},guard,wait));
  await assert.rejects(reconcile(job,provider,{...guard,held:async()=>false},wait));
  assert.equal(mutations,0);
  assert.throws(()=>renderAdapter(job,"tea-wrongworkspace","fixture"));
  for(const status of [403,503]) {
    const provider=renderAdapter(job,job.owner_id,"fixture",async()=>new Response(null,{status}));
    await assert.rejects(reconcile(job,provider,guard,wait));
  }
});

test("Render cannot attest from DELETE success, 503 or 404 alone",async()=>{
  for(const status of [204,503,403]) {
    let attempts=0;
    await assert.rejects(reconcile(job,{list:async()=>[item],detail:async()=>item,
      remove:async()=>{attempts++;if(status!==204)throw Error();}},guard,wait));
    assert.equal(attempts,1);
  }
  await assert.rejects(reconcile({...job,target:item.id},{list:async()=>[item],detail:async()=>null},guard,wait));
});

function launchFixture(role="viewer") {
  const actor="member-fixture", observer="audit", creator=role==="viewer"?actor:"provisioner";
  const scope={...job,kind:"neon",owner_id:"org-example",parent_ref:actor,role,observer,creator,
    reserved_at:new Date(start),armed_proof:"a".repeat(64),state:"RETIRING",created_at:null};
  const baseline=["one","two","three","four"];
  const old=baseline.map(id=>({id,org_id:scope.owner_id,access:role==="viewer"?"VIEWER":"NONE",
    name:id,sql:false,connectionString:false}));
  const p={id:"new",org_id:scope.owner_id,pg_version:17,name:item.name,creator,
    access:"ADMIN",lineage,created_at:item.createdAt,reservation:scope.armed_proof,
    grant:role==="viewer"?"creator":"explicit"};
  const auth={org:scope.owner_id,role,identity:actor,principal:"org_member",attested:true,
    shared:false,projectsComplete:true,adminProjects:[p.id]};
  const view={org:scope.owner_id,identity:observer,subject:actor,attested:true,shared:false,
    readOnly:true,activeComplete:true,recoverableComplete:true,active:[...old,p],recoverable:[]};
  const removed=[];
  const broker={inspect:async()=>auth,observer:{inventory:async()=>view},
    removeBound:async id=>{removed.push(id);view.active=old;view.recoverable=[p];return {accepted:true,id};}};
  const adapter=()=>launchAdapter(scope,broker,baseline,{now:()=>start+72000001,sleep:wait});
  return {scope,baseline,old,p,auth,view,broker,removed,adapter};
}

for (const role of ["viewer","collaborator"]) {
  test("Launch "+role+" recovers lost creation with immutable reservation and independent inventory",async()=>{
    const {scope,baseline,p,removed,adapter}=launchFixture(role);
    const instance=adapter();
    baseline[0]=p.id;
    scope.reserved_at.setTime(0);
    scope.lineage=randomUUID();
    let binds=0;
    const proof=await instance.retire({...guard,bind:async(id,time)=>{
      assert.equal(id,p.id);assert.equal(time.toISOString(),p.created_at);binds++;return true;
    }});
    assert.equal(binds,1);
    assert.deepEqual(removed,[p.id]);
    assert.match(proof,/^[a-f0-9]{64}$/);
  });

  test("Launch "+role+" refuses unproven permissions, drift and incomplete lists",async()=>{
    for (const mutate of [
      f=>f.auth.role="admin",f=>f.auth.attested=false,f=>f.auth.shared=true,
      f=>f.auth.principal="api_key_org",f=>f.auth.projectsComplete=false,
      f=>f.auth.adminProjects.push("one"),f=>f.auth.adminProjects=["other"],
      f=>f.view.identity=f.auth.identity,f=>f.view.subject="other",f=>f.view.shared=true,
      f=>f.view.activeComplete=false,f=>f.view.recoverableComplete=false,f=>f.view.readOnly=false,
      f=>f.view.active.pop(),f=>f.view.recoverable.push({...f.p,id:"copy"}),
      f=>f.old[0].access="ADMIN",f=>f.old[0].sql=true,f=>delete f.old[1].connectionString,
      f=>f.old[2].connectionString=true,f=>f.p.creator="other",f=>f.p.grant="implicit",
      f=>f.p.lineage=randomUUID(),f=>delete f.p.reservation,f=>f.p.created_at=new Date(start-1).toISOString(),
      f=>f.p.created_at=new Date(start+300000).toISOString(),
    ]) {
      const f=launchFixture(role);
      mutate(f);
      await assert.rejects(f.adapter().retire(guard),/launch/,String(mutate));
      assert.deepEqual(f.removed,[]);
    }
  });
}

test("Launch rejects partial binding, missing reservation or mutable creation timestamp",async()=>{
  for (const patch of [{target:"new"},{created_at:new Date(item.createdAt)},{armed_proof:null},
    {target:"one",created_at:new Date(item.createdAt)},{state:"RESERVED"},{observer:"member-fixture"},
    {role:"collaborator"}]) {
    const f=launchFixture();
    Object.assign(f.scope,patch);
    assert.throws(f.adapter,/invalid_launch/);
  }
  // A distinct creator is legal for a Viewer only with matching explicit grant.
  for (const configure of [
    f=>{f.scope.creator="other";},
    f=>{f.scope.creator="other";f.p.creator="other";},
    f=>{f.scope.creator="other";f.p.grant="explicit";},
  ]) {
    const candidate=launchFixture();
    configure(candidate);
    await assert.rejects(candidate.adapter().retire(guard),/unsafe_launch_target/);
    assert.deepEqual(candidate.removed,[]);
  }
  const f=launchFixture();
  let reads=0;
  f.broker.observer.inventory=async()=>{
    if (++reads===2) f.p.created_at=new Date(start+501).toISOString();
    return f.view;
  };
  await assert.rejects(f.adapter().retire(guard),/unsafe_launch_target/);
  assert.deepEqual(f.removed,[]);
});

test("mail failure cannot fall through to delivery or retry",async()=>{
  for (const result of [null,{rowCount:0,rows:[]},{rowCount:1,rows:[{won:false}]}]) {
    let queries=0;
    const reserve=mailClaim(run,job.scope,async()=>({query:async()=>{queries++;if(!result) throw Error();return result;},end:wait}));
    await assert.rejects(reserve(),/consumed/);
    await assert.rejects(reserve(),/already_attempted/);
    assert.equal(queries,1);
  }
});

test("Render database uses owner identity and verifies disappearance despite a lost reply",async()=>{
  const db={...job,kind:"postgres"};
  const instance={...item,id:"dpg-abcdefghij-a",owner:{id:job.owner_id},ownerId:undefined};
  let removed=0;
  const provider=renderAdapter(db,db.owner_id,"fixture",async(url,options)=>{
    if (url.endsWith("/owners/"+job.owner_id)) return Response.json({id:job.owner_id});
    if (url.includes("/postgres?")) return Response.json(removed?[]:[{postgres:instance}]);
    if (!url.endsWith("/postgres/"+instance.id)) throw Error("unexpected_url");
    if (options.method==="DELETE") { removed++;return new Response(null,{status:503}); }
    return removed?new Response(null,{status:404}):Response.json(instance);
  });
  assert.ok(await reconcile(db,provider,guard,wait));
  assert.equal(removed,1);
});

test("Launch cannot bind or certify a recoverable-only candidate without an active sighting",async()=>{
  const f=launchFixture();
  f.view.active=f.old;f.view.recoverable=[f.p];
  let binds=0;
  await assert.rejects(f.adapter().retire({...guard,bind:async()=>{binds++;}}),/launch_sighting_unconfirmed/);
  assert.equal(binds,0);
  assert.deepEqual(f.removed,[]);
});
test("Launch must commit the exact active sighting before its last lease check and deletion",async()=>{
  const f=launchFixture();
  await assert.rejects(f.adapter().retire({...guard,sight:async id=>{
    assert.equal(id,f.p.id);
    throw Error("sighting_commit_unknown");
  }}),/sighting_commit_unknown/);
  assert.deepEqual(f.removed,[]);
});

test("Launch never retries a lost delete or accepts negative journal acknowledgements",async()=>{
  for(const phase of ["unknown","bind","sight","claim"]){
    const f=launchFixture();
    f.broker.removeBound=async id=>{
      f.removed.push(id);
      throw Object.assign(Error("lost"),{code:"outcome_unknown"});
    };
    await assert.rejects(f.adapter().retire({...guard,bind:async()=>phase!=="bind",
      sight:async()=>phase!=="sight",claim:async()=>phase!=="claim"}));
    assert.equal(f.removed.length,phase==="unknown"?1:0);
  }
});

test("recoverable metadata cannot replace a missing or mismatched Launch response",async()=>{
  for(const reply of [null,{accepted:false,id:"new"},{accepted:true,id:"other"}]){
    const f=launchFixture();
    const remove=f.broker.removeBound;
    f.broker.removeBound=async id=>{await remove(id);return reply;};
    await assert.rejects(f.adapter().retire(guard),/unconfirmed_neon_retirement/);
    assert.equal(f.removed.length,1);
  }
});
