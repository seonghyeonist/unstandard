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
const guard={held:async()=>true,bind:wait};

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

test("Launch broker fence excludes existing projects and ambiguous identity after lost POST",async()=>{
  const scope={...job,kind:"neon",owner_id:"org-example",parent_ref:"member-fixture"};
  const old={id:"old",org_id:scope.owner_id,access:"VIEWER"};
  const p={id:"new",org_id:scope.owner_id,pg_version:17,name:item.name,creator:scope.parent_ref,
    access:"ADMIN",lineage,created_at:item.createdAt};
  const clock={now:()=>start+72000001,sleep:wait};
  let gone=false;
  const base={org:scope.owner_id,role:"viewer",identity:scope.parent_ref,complete:true,active:[old,p],recoverable:[]};
  for(const patch of [{role:"admin"},{complete:false},{active:[old,{...p,lineage:randomUUID()}]},
    {active:[old,p,{...p,id:"copy"}]},{active:[{...old,access:"ADMIN"},p]},{active:[old,{...p,creator:"other"}]}])
    await assert.rejects(launchAdapter(scope,{inspect:async()=>({...base,...patch})},["old"],clock).retire(guard));
  const proof=await launchAdapter(scope,{inspect:async()=>gone?{...base,active:[old],recoverable:[p]}:base,
    removeBound:async id=>{assert.equal(id,p.id);gone=true;}},["old"],clock).retire(guard);
  assert.match(proof,/^[a-f0-9]{64}$/);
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
