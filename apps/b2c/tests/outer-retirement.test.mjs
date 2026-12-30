import assert from "node:assert/strict";
import {generateKeyPairSync,createHash,sign} from "node:crypto";
import test from "node:test";
import {journalCredentials,journalTrust,mockJournal} from "./outer-journal-fixture.mjs";
import {canonical,OUTER_WORKSPACE,verifyManifest,outerReadAdapter,inspectOuter,outerRetirementStep,outerRegistryRetirementStep} from "../ops/recovery/outer-retirement.mjs";

const start="2026-12-25T00:00:00.000Z", deadline="2026-12-26T00:00:00.000Z";
const now=Date.parse("2026-12-25T02:00:00.000Z");
const run="11111111-1111-4111-8111-111111111111", suffix=run.replaceAll("-","").slice(0,16);
const project="prj-dcn0ubcipgvc73au2rmg", environment="evm-dcn0ubcipgvc73au2rn0", executorId="outside-synthetic-executor";
const id=(prefix,c)=>prefix+"-"+c.repeat(20);
const registry={id:"rgc-"+ "d".repeat(20),name:"unstandard-registry-"+suffix+"-pull",registry:"GITHUB",updatedAt:"2026-12-25T00:00:30.000Z"};
const disk={role:"disk",id:id("dsk","4"),name:"control-ledger",serviceId:id("srv","3"),sizeGB:1,mountPath:"/var/lib/postgresql/data",
  reservedAt:start,createdAt:"2026-12-25T00:02:00.000Z"};
const imagePath="ghcr.io/example/fixture@sha256:"+"b".repeat(64);
const services=[
  {role:"cron",id:id("crn","1"),name:"unstandard-retire-"+suffix},
  {role:"gateway",id:id("srv","2"),name:"unstandard-control-"+suffix},
  {role:"database",id:id("srv","3"),name:"unstandard-control-db-"+suffix},
].map(s=>({...s,imagePath,registryCredentialId:registry.id,reservedAt:start,createdAt:"2026-12-25T00:01:00.000Z"}));
const manifest={version:1,workspace:OUTER_WORKSPACE,project,environment,region:"ohio",run,suffix,revision:"a".repeat(40),
  startedAt:start,deadline,services,disk,registryCredentials:[registry]};
const planner=generateKeyPairSync("ed25519"),observer=generateKeyPairSync("ed25519");
const pub=k=>k.publicKey.export({type:"spki",format:"pem"}).toString();
const fp=k=>createHash("sha256").update(k.publicKey.export({type:"spki",format:"der"})).digest("hex");
const trust={plannerPublicKey:pub(planner),plannerFingerprint:fp(planner),observerPublicKey:pub(observer),observerFingerprint:fp(observer)};
const envelope=(purpose,payload,key)=>({payload:structuredClone(payload),signature:sign(null,Buffer.from(purpose+"\n"+canonical(payload)),key.privateKey).toString("base64")});
const signedManifest=(m=manifest)=>envelope("unstandard-outer-manifest-v1",m,planner);
const gateFor=(m=manifest,patch={})=>{
  const scope=verifyManifest(signedManifest(m),trust);
  return envelope("unstandard-outer-gate-v1",{version:1,manifestHash:scope.manifestHash,run:m.run,
    observedAt:"2026-12-25T01:59:00.000Z",expiresAt:"2026-12-25T02:05:00.000Z",executorId,
    arm:envelope("unstandard-outer-arm-v1",{provider:"render",workspace:m.workspace,project:m.project,
      environment:m.environment,region:m.region,run:m.run,suffix:m.suffix,revision:m.revision,
      startedAt:m.startedAt,deadline:m.deadline,executorId:patch.executorId??executorId,
      armedAt:"2026-12-24T23:59:59.000Z",scheduleDigest:"d".repeat(64)},observer),
    seenIds:[...m.services.map(s=>s.id),...(m.disk?[m.disk.id]:[])],
    evidence:Object.fromEntries(["allDescendantAbsence","ledgerArchive","roleWithdrawal","innerKeyWithdrawal",
      "schedulerQuiescence","providerSighting","outsideFence","billingReconciliation"].map(k=>[k,"c".repeat(64)])),...patch},observer);
};
function fixture(){
  const records=new Map(services.map(s=>[s.id,{id:s.id,name:s.name,createdAt:s.createdAt,ownerId:OUTER_WORKSPACE,environmentId:environment,
    type:({cron:"cron_job",gateway:"web_service",database:"private_service"})[s.role],
    serviceDetails:{region:"ohio",runtime:"image"},imagePath:s.imagePath,registryCredential:{id:registry.id,name:registry.name},
    autoDeploy:"no",autoDeployTrigger:"off",suspended:"suspended"}]));
  let diskRecord={id:disk.id,name:disk.name,createdAt:disk.createdAt,serviceId:disk.serviceId,sizeGB:disk.sizeGB,mountPath:disk.mountPath};
  let registryRecord={...registry,username:"metadata-not-secret"};
  const calls=[];
  const response=(value)=>value===null?new Response(null,{status:404}):Response.json(value);
  const read=async(raw,opts)=>{
    const url=new URL(raw);assert.equal(url.origin,"https://api.render.com");
    assert.equal(opts.method,"GET");assert.equal(opts.redirect,"error");calls.push(url.pathname+url.search);
    const path=url.pathname.replace(/^\/v1\//,"");
    if(path==="owners/"+OUTER_WORKSPACE) return response({id:OUTER_WORKSPACE,name:"unstandard-synthetic-control"});
    if(path==="projects/"+project) return response({id:project,name:"unstandard-rehearsal",owner:{id:OUTER_WORKSPACE},environmentIds:[environment]});
    if(path==="environments/"+environment) return response({id:environment,name:"synthetic",projectId:project,
      serviceIds:[...records.keys()],databasesIds:[],redisIds:[],envGroupIds:[]});
    if(path.startsWith("services/"))return response(records.get(path.split("/").at(-1))??null);
    if(path==="disks/"+disk.id)return response(diskRecord);
    if(path==="registrycredentials/"+registry.id)return response(registryRecord);
    assert.equal(url.searchParams.get("ownerId"),OUTER_WORKSPACE);
    const wrap=(field,items)=>items.map(item=>({[field]:item,cursor:"cursor-"+item.id}));
    if(url.searchParams.has("cursor"))return response([]);
    if(path==="projects") return response(wrap("project",[{id:project,owner:{id:OUTER_WORKSPACE}}]));
    if(path==="services"){assert.equal(url.searchParams.get("includePreviews"),"true");return response(wrap("service",[...records.values()]));}
    if(path==="disks")return response(wrap("disk",diskRecord?[diskRecord]:[]));
    if(path==="registrycredentials")return response(registryRecord?[{...registryRecord}]:[]);
    if(["postgres","key-value","workflows","blueprints","env-groups","build-sources","dedicated-ips"].includes(path))return response([]);
    throw Error("unexpected mock API");
  };
  const provider=outerReadAdapter(verifyManifest(signedManifest(),trust),"dummy-only",read);
  return {provider,read,records,calls,clearDisk:()=>{diskRecord=null;},renameDisk:()=>{diskRecord={...diskRecord,serviceId:id("srv","9")};},
    clearRegistry:()=>{registryRecord=null;},changeRegistry:()=>{registryRecord={...registryRecord,updatedAt:"2026-12-25T00:00:45.000Z"};}};
}
function runStep(f,patch={}){
  const claimed=new Set(),absent=new Set(),deletes=[];
  const guard={claim:async a=>{if(claimed.has(a.id))return false;claimed.add(a.id);return true;},
    markAbsent:async (_hash,id,proof)=>{assert.match(proof,/^[a-f0-9]{64}$/);absent.add(id);return true;}};
  const options={manifestEnvelope:signedManifest(),gateEnvelope:gateFor(),trust,provider:f.provider,guard,executorId,
    clock:()=>now,wait:async()=>{},deleteExact:async a=>{
      deletes.push(a);if(a.role==="disk")f.clearDisk();else f.records.delete(a.id);
    },...patch};
  return {step:()=>outerRetirementStep(options),options,guard,claimed,absent,deletes};
}

test("outer manifest must be separately signed, exact scope, bound timestamps and immutable",()=>{
  const m=verifyManifest(signedManifest(),trust);
  assert.equal(m.manifest.workspace,OUTER_WORKSPACE);
  assert.ok(Object.isFrozen(m.manifest.services[0]));
  const mutated=signedManifest();mutated.payload.workspace="tea-other";
  assert.throws(()=>verifyManifest(mutated,trust),/outer_signature_invalid/);
  for(const patch of [
    {workspace:"tea-other"},{project:"prj-other"},{environment:"evm-other"},
    {suffix:"deadbeefdeadbeef"},{deadline:"2026-12-27T00:00:00.000Z"},
    {services:[{...services[0],name:"unstandard-production"}]},
    {services:[{...services[0],createdAt:"2026-12-25T00:06:00.000Z"}]},
    {disk:{...disk,serviceId:id("srv","9")}},
  ]) assert.throws(()=>verifyManifest(signedManifest({...manifest,...patch}),trust),/outer_.*invalid/);
  assert.throws(()=>verifyManifest(signedManifest(),{...trust,observerPublicKey:pub(planner),observerFingerprint:fp(planner)}),/outer_separation_invalid/);
});

test("raw adapter is GET-only and cannot even look up an unregistered service/disk/credential ID",async()=>{
  const f=fixture(),scope=verifyManifest(signedManifest(),trust);
  assert.throws(()=>f.provider.service(id("srv","9")),/outer_invalid_id/);
  assert.throws(()=>f.provider.disk(id("dsk","9")),/outer_invalid_id/);
  assert.throws(()=>f.provider.registryDetail(id("rcr","9")),/outer_invalid_id/);
  const inspected=await inspectOuter(scope,f.provider,true);
  assert.equal(inspected.targets.length,4);
  assert.ok(inspected.targets.every(t=>t.state==="present"));
  assert.equal(inspected.registry[0].state,"present");
});

test("outside gated teardown orders cron, gateway, disk, DB; prior sight plus two reads and no registry self-attestation",async()=>{
  const f=fixture(),run=runStep(f);
  for(const role of ["cron","gateway","disk","database"]){
    const result=await run.step();
    assert.equal(result.action.role,role);
    assert.equal(result.action.state,"delete-requested-unconfirmed");
    assert.equal(result.finalProof,false);
  }
  const done=await run.step();
  assert.equal(done.verifiedAbsent.length,4);
  assert.equal(done.action,null);
  assert.equal(done.registry[0].state,"present");
  assert.equal(done.finalProof,false);
  assert.equal(run.deletes.length,4);
  f.clearRegistry();
  const again=await run.step();
  assert.equal(again.registry[0].state,"missing-external-proof-required");
  assert.equal(again.finalProof,false);
  assert.equal(run.deletes.length,4);
});

test("unexpected assets, active resources, orphan disk and stale or forged outside gate fail closed before mutation",async()=>{
  for(const mutate of [
    f=>f.records.set(id("srv","9"),{id:id("srv","9")}),
    f=>f.records.get(services[0].id).createdAt="2026-12-25T00:03:00.000Z",
    f=>f.records.get(services[0].id).suspended="not_suspended",
    f=>f.renameDisk(),
    f=>f.records.delete(services[2].id),
  ]){
    const f=fixture();mutate(f);const r=runStep(f);
    await assert.rejects(r.step(),/outer_/);assert.equal(r.deletes.length,0);
  }
  for(const patch of [
    {gateEnvelope:gateFor(manifest,{expiresAt:"2026-12-25T01:59:30.000Z"})},
    {gateEnvelope:gateFor(manifest,{seenIds:[]})},
    {gateEnvelope:gateFor(manifest,{executorId:"outside-wrong-executor"})},
    {deleteExact:undefined},
  ]){
    const r=runStep(fixture(),patch);
    await assert.rejects(r.step(),/outer_/);assert.equal(r.deletes.length,0);
  }
});

test("ambiguous delete consumes the external CAS and does not blindly retry an existing resource",async()=>{
  const f=fixture();let attempts=0;
  const r=runStep(f,{deleteExact:async()=>{attempts++;throw Error("unknown provider outcome");}});
  assert.equal((await r.step()).action.state,"delete-unconfirmed");
  assert.equal((await r.step()).action.state,"already-reserved-no-retry");
  assert.equal(attempts,1);
});

test("full inventory page or 403 is not authoritative absence",async()=>{
  const f=fixture();
  const scope=verifyManifest(signedManifest(),trust);
  const full={...f.provider,managedPostgres:async()=>Array(100).fill({})};
  await assert.rejects(inspectOuter(scope,full,true),/outer_/);
  const denied=outerReadAdapter(scope,"dummy-only",async()=>new Response(null,{status:403}));
  await assert.rejects(inspectOuter(scope,denied,true),/outer_provider_read_unconfirmed/);
});


test("a CAS callback cannot rewrite the exact path or swap in a different signed gate",async()=>{
  const r=runStep(fixture());
  r.guard.claim=async action=>{
    assert.throws(()=>{action.path="services/other";},TypeError);
    Object.assign(r.options.gateEnvelope,gateFor(manifest,{executorId:"outside-another-runner"}));
    return true;
  };
  await assert.rejects(r.step(),/outer_gate_changed/);
  assert.equal(r.deletes.length,0);
});

test("clock rollback, non-numeric time and a sighting before creation fail closed",async()=>{
  const times=[now,now-1];
  for(const patch of [{clock:()=>times.shift()},{clock:()=>NaN},
    {clock:()=>Date.parse(start),gateEnvelope:gateFor(manifest,{observedAt:start,expiresAt:"2026-12-25T00:05:00.000Z"})}]){
    const r=runStep(fixture(),patch);
    await assert.rejects(r.step(),/outer_clock_invalid|outer_gate_stale/);
    assert.equal(r.deletes.length,0);
  }
});

test("lost claim acknowledgement, denied reads, rate limits and provider faults never authorize a write",async()=>{
  const lost=runStep(fixture());
  lost.guard.claim=async()=>{throw Error("ack_lost");};
  await assert.rejects(lost.step(),/ack_lost/);
  assert.equal(lost.deletes.length,0);
  for(const status of [401,403,429,500,503]){
    const provider=outerReadAdapter(verifyManifest(signedManifest(),trust),"dummy",async()=>new Response(null,{status}));
    const r=runStep(fixture(),{provider});
    await assert.rejects(r.step(),/outer_provider_read_unconfirmed/);
    assert.equal(r.deletes.length,0);
  }
});

test("external transport uses only exact signed target and distinct keys, 204 is not proof",async ctx=>{
  const {retireOne}=await import("../ops/recovery/outer-executor.mjs");
  const f=fixture(),writes=[];
  ctx.mock.method(Date,"now",()=>now);
  ctx.mock.method(globalThis,"fetch",async(raw,opts)=>{
    if(opts.method==="GET")return f.read(raw,opts);
    writes.push([raw,opts.method,opts.redirect,opts.headers.authorization]);
    return new Response(null,{status:204});
  });
  const journal=mockJournal(ctx);
  const opts={...runStep(f).options,journalTrust,journalCredentials,readKey:"fixture-read",deleteKey:"fixture-write"};
  await assert.rejects(retireOne({...opts,pool:{query(){},connect(){}}}),/preflight/);
  await assert.rejects(retireOne({...opts,journalTrust:undefined}),/preflight/);
  await assert.rejects(retireOne({...opts,deleteKey:opts.readKey}),/preflight/);
  const result=await retireOne(opts);
  assert.equal(result.action.state,"delete-requested-unconfirmed");
  assert.equal(result.finalProof,false);
  assert.equal(journal.calls.at(-1).sql,"COMMIT");
  assert.ok(journal.calls.some(c=>c.sql.startsWith("INSERT INTO outer_guard.claims")));
  assert.deepEqual(writes,[["https://api.render.com/v1/services/"+services[0].id,"DELETE","error","Bearer fixture-write"]]);
});

test("external executor never reaches Render DELETE when journal COMMIT acknowledgement is lost",async ctx=>{
  const {retireOne}=await import("../ops/recovery/outer-executor.mjs");
  const f=fixture(),writes=[];
  ctx.mock.method(Date,"now",()=>now);
  ctx.mock.method(globalThis,"fetch",async(raw,opts)=>{
    if(opts.method==="GET")return f.read(raw,opts);
    writes.push(raw);
    return new Response(null,{status:204});
  });
  const journal=mockJournal(ctx,{lostCommitAfterInsert:true});
  await assert.rejects(retireOne({...runStep(f).options,journalTrust,journalCredentials,
    readKey:"fixture-read",deleteKey:"fixture-write"}),/outer_journal_unconfirmed/);
  assert.equal(writes.length,0);
  assert.equal(journal.calls.filter(c=>c.sql.startsWith("INSERT INTO outer_guard.claims")).length,1);
  assert.equal(journal.calls.at(-1).sql,"COMMIT");
});

test("a 200 null detail never proves absence or permits retiring the next resource",async()=>{
  const f=fixture(),scope=verifyManifest(signedManifest(),trust);
  f.records.delete(services[0].id);
  const provider=outerReadAdapter(scope,"dummy-only",(url,opts)=>
    url.endsWith("/services/"+services[0].id)?Response.json(null):f.read(url,opts));
  const r=runStep(f,{provider});
  await assert.rejects(r.step(),/outer_provider_read_unconfirmed/);
  assert.equal(r.absent.size,0);
  assert.equal(r.claimed.size,0);
  assert.equal(r.deletes.length,0);
});

test("report deadline crossings during remote deletion, CAS denial or final absence commit",async()=>{
  const end=Date.parse(deadline);
  for(const phase of ["delete","denied","absent"]){
    let clock=end-1000;
    const f=fixture(),r=runStep(f,{clock:()=>clock,gateEnvelope:gateFor(manifest,{
      observedAt:new Date(end-30000).toISOString(),expiresAt:new Date(end+30000).toISOString()})});
    if(phase==="delete")r.options.deleteExact=async()=>{clock=end;};
    if(phase==="denied")r.guard.claim=async()=>{clock=end;return false;};
    if(phase==="absent"){
      f.records.clear();f.clearDisk();
      r.guard.markAbsent=async(_hash,target)=>{if(target===services[2].id)clock=end;return true;};
    }
    assert.equal((await r.step()).breached,true,phase);
  }
});

test("outside execution requires the independent pre-arm before inventory or CAS",async()=>{
  const r=runStep(fixture());
  const old={...r.options.gateEnvelope.payload};
  delete old.arm;
  r.options.gateEnvelope=envelope("unstandard-outer-gate-v1",old,observer);
  await assert.rejects(r.step(),/outer_gate_invalid/);
  assert.equal(r.claimed.size,0);
});

test("pre-arm cannot be swapped, backfilled at launch, or consumed after cutoff",async()=>{
  const arm=gateFor().payload.arm;
  for(const change of [{provider:"fake"},{run:"other"},{executorId:"outside-wrong-executor"},
    {armedAt:start},{scheduleDigest:null},{deadline:start}]){
    const altered=envelope("unstandard-outer-arm-v1",{...arm.payload,...change},observer);
    const r=runStep(fixture(),{gateEnvelope:gateFor(manifest,{arm:altered})});
    await assert.rejects(r.step(),/outer_arm_invalid/);
    assert.equal(r.claimed.size,0);
  }
  const r=runStep(fixture(),{clock:()=>Date.parse(deadline),gateEnvelope:gateFor(manifest,{
    observedAt:"2026-12-25T23:59:55.000Z",expiresAt:"2026-12-26T00:00:05.000Z"})});
  await assert.rejects(r.step(),/outer_arm_invalid/);
  assert.equal(r.deletes.length,0);
});

test("short cursor pages are traversed to terminal empty and cannot hide an unrelated project",async()=>{
  const f=fixture(),scope=verifyManifest(signedManifest(),trust);
  const calls=[];
  const provider=outerReadAdapter(scope,"dummy-only",async(raw,opts)=>{
    const url=new URL(raw);
    if(url.pathname.endsWith("/projects")){
      const cursor=url.searchParams.get("cursor");calls.push(cursor);
      if(cursor===null)return Response.json([{project:{id:project,owner:{id:OUTER_WORKSPACE}},cursor:"page-one"}]);
      if(cursor==="page-one")return Response.json([{project:{id:"prj-unexpected",owner:{id:OUTER_WORKSPACE}},cursor:"page-two"}]);
      if(cursor==="page-two")return Response.json([]);
    }
    return f.read(raw,opts);
  });
  const r=runStep(f,{provider});
  await assert.rejects(r.step(),/outer_provider_scope_mismatch/);
  assert.deepEqual(calls,[null,"page-one","page-two"]);
  assert.equal(r.claimed.size,0);
  assert.equal(r.deletes.length,0);
});
test("cursor repetition, absent cursor, duplicate IDs, and malformed short pages fail closed",async()=>{
  const scope=verifyManifest(signedManifest(),trust);
  for(const scenario of ["repeat","missing","duplicate-id","malformed"]){
    const provider=outerReadAdapter(scope,"dummy-only",async(raw)=>{
      const cursor=new URL(raw).searchParams.get("cursor");
      if(scenario==="repeat")return Response.json([{project:{id:project},cursor:"same"}]);
      if(scenario==="missing")return Response.json([{project:{id:project}}]);
      if(scenario==="duplicate-id")return Response.json([{project:{id:project},cursor:cursor?"two":"one"}]);
      return Response.json([{project:null,cursor:"one"}]);
    });
    await assert.rejects(provider.projects(),/outer_inventory_incomplete|outer_inventory_invalid/);
  }
});


test("registry credentials accept provider-confirmed raw array without cursor, with fixed owner and limit",async()=>{
  const f=fixture(),scope=verifyManifest(signedManifest(),trust),calls=[];
  const provider=outerReadAdapter(scope,"dummy-only",async(raw,opts)=>{
    const url=new URL(raw);
    if(url.pathname.endsWith("/registrycredentials")){
      calls.push(url);
      assert.equal(url.searchParams.get("ownerId"),OUTER_WORKSPACE);
      assert.equal(url.searchParams.get("limit"),"100");
      assert.equal(url.searchParams.has("cursor"),false);
      assert.equal(url.searchParams.has("name"),false);
      return Response.json([{...registry}]);
    }
    return f.read(raw,opts);
  });
  const r=await inspectOuter(scope,provider,true);
  assert.equal(r.registry[0].state,"present");
  assert.equal(calls.length,1);
});
test("registry array cap, duplicate IDs, malformed entries and unknown credentials fail closed",async()=>{
  const f=fixture(),scope=verifyManifest(signedManifest(),trust);
  const providerFor=items=>outerReadAdapter(scope,"dummy-only",async(raw,opts)=>
    new URL(raw).pathname.endsWith("/registrycredentials")?Response.json(items):f.read(raw,opts));
  const rows=Array.from({length:99},(_,i)=>({...registry,id:"rgc-"+String(i).padStart(20,"0")}));
  assert.equal((await providerFor(rows).registry()).length,99);
  await assert.rejects(providerFor([...rows,{...registry,id:"rgc-"+"9".repeat(20)}]).registry(),/outer_inventory_incomplete/);
  for(const items of [[registry,registry],[null],[{...registry,id:""}],[{credential:registry}],[{...registry,id:"malformed id"}]]){
    await assert.rejects(providerFor(items).registry(),/outer_inventory_invalid|outer_inventory_incomplete/);
  }
  const r=runStep(f,{provider:providerFor([registry,{...registry,id:"rgc-"+"f".repeat(20)}])});
  await assert.rejects(r.step(),/outer_unexpected_workspace_asset/);
  assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
});

const releaseFor=(m=manifest,g=gateFor(m),patch={})=>envelope("unstandard-outer-registry-release-v1",{
  version:1,manifestHash:verifyManifest(signedManifest(m),trust).manifestHash,
  outerGateHash:createHash("sha256").update(canonical(g.payload)).digest("hex"),run:m.run,executorId,
  target:m.registryCredentials[0],reservedAt:start,creationObservedAt:"2026-12-25T00:00:35.000Z",
  observedAt:"2026-12-25T01:59:30.000Z",expiresAt:"2026-12-25T02:04:00.000Z",
  preCreateInventoryHash:"1".repeat(64),creationReceiptHash:"2".repeat(64),
  upstreamWithdrawalHash:"3".repeat(64),serviceDiskAbsenceHash:"4".repeat(64),...patch,
},observer);
function registryRun(f,patch={}){
  const g=gateFor();const r=runStep(f,{gateEnvelope:g,registryReleaseEnvelope:releaseFor(manifest,g),...patch});
  return {...r,step:()=>outerRegistryRetirementStep(r.options)};
}
function clearServiceDisk(f){f.records.clear();f.clearDisk();}

test("separate registry release is required and exact durable claim precedes one DELETE and independent absence",async()=>{
  const f=fixture();clearServiceDisk(f);
  let attempted=0;
  const r=registryRun(f,{deleteExact:async action=>{
    assert.equal(action.method,"DELETE");assert.equal(action.role,"registry");
    assert.equal(action.path,"registrycredentials/"+registry.id);
    assert.ok(r.claimed.has(action.id));assert.ok(Object.isFrozen(action));
    attempted++;f.clearRegistry();
  }});
  const first=await r.step();
  assert.equal(first.state,"delete-requested-unconfirmed");assert.equal(first.finalProof,false);
  assert.equal(attempted,1);assert.equal(r.absent.size,0);
  const second=await r.step();
  assert.equal(second.state,"registry-absence-observed");assert.equal(second.finalProof,false);
  assert.equal(attempted,1);assert.deepEqual([...r.absent],[registry.id]);
});

test("registry release never acts while any bootstrap service or disk remains",async()=>{
  const f=fixture();const r=registryRun(f);
  await assert.rejects(r.step(),/outer_registry_service_disk_present/);
  assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
});

test("missing Build sources read scope continues to block registry deletion",async()=>{
  const f=fixture();clearServiceDisk(f);
  const provider=outerReadAdapter(verifyManifest(signedManifest(),trust),"dummy-only",async(raw,options)=>
    new URL(raw).pathname.endsWith("/build-sources")?new Response(null,{status:403}):f.read(raw,options));
  const r=registryRun(f,{provider});
  await assert.rejects(r.step(),/outer_provider_read_unconfirmed/);
  assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
});

test("registry release demands exact signed provenance, current gate and creation window",async()=>{
  const f=fixture();clearServiceDisk(f);const g=gateFor();
  for(const patch of [
    {registryReleaseEnvelope:undefined},
    {registryReleaseEnvelope:envelope("unstandard-outer-registry-release-v1",releaseFor().payload,planner)},
    {registryReleaseEnvelope:releaseFor(manifest,g,{upstreamWithdrawalHash:""})},
    {registryReleaseEnvelope:releaseFor(manifest,g,{outerGateHash:"5".repeat(64)})},
    {registryReleaseEnvelope:releaseFor(manifest,g,{target:{...registry,id:id("rgc","9")}})},
    {registryReleaseEnvelope:releaseFor(manifest,g,{reservedAt:"2026-12-24T23:59:55.000Z"})},
    {registryReleaseEnvelope:releaseFor(manifest,g,{creationObservedAt:"2026-12-25T00:06:00.000Z"})},
    {registryReleaseEnvelope:releaseFor(manifest,g,{expiresAt:"2026-12-25T01:59:59.000Z"})},
  ]){
    const r=registryRun(f,patch);
    await assert.rejects(r.step(),/outer_/);assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
  }
});

test("registry 404 or ambiguous response never authorizes a second network DELETE",async()=>{
  const f=fixture();clearServiceDisk(f);let attempted=0;
  const r=registryRun(f,{deleteExact:async()=>{attempted++;throw Error("unexpected provider status 404");}});
  assert.equal((await r.step()).state,"delete-unconfirmed");
  assert.equal((await r.step()).state,"already-reserved-no-retry");assert.equal(attempted,1);
});

test("registry replacement or changed release after durable claim burns the attempt and blocks DELETE",async()=>{
  const f=fixture();clearServiceDisk(f);
  const r=registryRun(f);
  r.guard.claim=async()=>{Object.assign(r.options.registryReleaseEnvelope,releaseFor(manifest,gateFor(),{creationReceiptHash:"6".repeat(64)}));return true;};
  await assert.rejects(r.step(),/outer_registry_release_changed/);assert.equal(r.deletes.length,0);
  const f2=fixture();clearServiceDisk(f2);const r2=registryRun(f2);
  r2.guard.claim=async()=>{f2.changeRegistry();return true;};
  await assert.rejects(r2.step(),/outer_registry_identity_mismatch/);assert.equal(r2.deletes.length,0);
});


test("registry transport uses separate exact write key only after real journal wrapper COMMIT",async ctx=>{
  const {retireRegistryOne}=await import("../ops/recovery/outer-executor.mjs");
  const f=fixture();clearServiceDisk(f);const writes=[];
  ctx.mock.method(Date,"now",()=>now);
  const journal=mockJournal(ctx);
  ctx.mock.method(globalThis,"fetch",async(raw,opts)=>{
    if(opts.method==="GET")return f.read(raw,opts);
    assert.equal(journal.calls.at(-1).sql,"COMMIT");
    writes.push([raw,opts.method,opts.redirect,opts.headers.authorization]);return new Response(null,{status:204});
  });
  const opts={...registryRun(f).options,journalTrust,journalCredentials,readKey:"fixture-read",registryDeleteKey:"registry-write"};
  await assert.rejects(retireRegistryOne({...opts,registryDeleteKey:opts.readKey}),/preflight/);
  await assert.rejects(retireRegistryOne({...opts,pool:{}}),/preflight/);
  const result=await retireRegistryOne(opts);
  assert.equal(result.state,"delete-requested-unconfirmed");assert.equal(result.finalProof,false);
  assert.deepEqual(writes,[["https://api.render.com/v1/registrycredentials/"+registry.id,"DELETE","error","Bearer registry-write"]]);
  assert.equal(journal.calls.filter(c=>c.sql.startsWith("INSERT INTO outer_guard.claims")).length,1);
});
test("registry transport cannot send DELETE after journal claim COMMIT loss",async ctx=>{
  const {retireRegistryOne}=await import("../ops/recovery/outer-executor.mjs");
  const f=fixture();clearServiceDisk(f);const writes=[];
  ctx.mock.method(Date,"now",()=>now);
  const journal=mockJournal(ctx,{lostCommitAfterInsert:true});
  ctx.mock.method(globalThis,"fetch",async(raw,opts)=>{
    if(opts.method==="GET")return f.read(raw,opts);
    writes.push(raw);return new Response(null,{status:204});
  });
  await assert.rejects(retireRegistryOne({...registryRun(f).options,journalTrust,journalCredentials,
    readKey:"fixture-read",registryDeleteKey:"registry-write"}),/outer_journal_unconfirmed/);
  assert.equal(writes.length,0);assert.equal(journal.calls.at(-1).sql,"COMMIT");
});

// The real support evidence postdates the historical V42 fixtures. Translate
// their timestamps into a distinct future synthetic run without changing IDs.
const shiftDate=s=>s.replaceAll("2026-12-24","2026-12-30").replaceAll("2026-12-25","2026-12-31").replaceAll("2026-12-26","2027-01-01");
const shiftObject=o=>JSON.parse(shiftDate(JSON.stringify(o)));
const v43Now=Date.parse(shiftDate(new Date(now).toISOString()));
const v43Manifest=shiftObject(manifest);
const v43Scope=verifyManifest(signedManifest(v43Manifest),trust);
const v43Gate=envelope("unstandard-outer-gate-v1",{
  ...shiftObject(gateFor().payload),manifestHash:v43Scope.manifestHash,
  arm:envelope("unstandard-outer-arm-v1",shiftObject(gateFor().payload.arm.payload),observer)
},observer);
const v43Release=envelope("unstandard-outer-registry-release-v1",{
  ...shiftObject(releaseFor().payload),manifestHash:v43Scope.manifestHash,
  outerGateHash:createHash("sha256").update(canonical(v43Gate.payload)).digest("hex")
},observer);
const attestationFor=(patch={},key=observer)=>envelope("unstandard-outer-build-source-na-v1",{
  version:1,workspace:OUTER_WORKSPACE,manifestHash:v43Scope.manifestHash,run:manifest.run,executorId,
  status:"feature-disabled-no-linked-or-standalone",
  supportCheckedAt:"2026-12-30T19:49:00Z",
  supportEvidenceHash:"a826a5eb2a0b5f3998723e43eba8f16c6681d6aff26d92b377ffba9fc71f7599",
  featureObservationHash:"b".repeat(64),observedAt:"2026-12-31T01:59:00Z",
  expiresAt:"2026-12-31T02:05:00Z",...patch
},key);
const buildDenied=()=>Response.json({code:"insufficient_token_scope",
  message:"Your API key lacks required permissions. This endpoint requires at least the following scopes: buildsources.read."},{status:403});
function v43Fixture({buildResponse=buildDenied,otherResponse}={}){
  const f=fixture();
  const provider=outerReadAdapter(v43Scope,"dummy-only",async(raw,opts)=>{
    const u=new URL(raw);
    if(u.pathname==="/v1/build-sources")return buildResponse(u);
    if(otherResponse){const response=otherResponse(u);if(response)return response;}
    const res=await f.read(raw,opts);
    return res.status===200?Response.json(shiftObject(await res.json())):res;
  });
  return {...f,provider};
}
const v43Step=(f,patch={})=>runStep(f,{manifestEnvelope:signedManifest(v43Manifest),
  gateEnvelope:structuredClone(v43Gate),clock:()=>v43Now,
  buildSourceAttestationEnvelope:attestationFor(),...patch});
test("exact missing scope plus fresh independently signed provider N/A is distinct from listed absence",async()=>{
  const f=v43Fixture();
  const r=v43Step(f);
  const result=await r.step();
  assert.equal(result.buildSources.state,"not-applicable");
  assert.match(result.buildSources.attestationHash,/^[a-f0-9]{64}$/);
  assert.equal(result.action.role,"cron");
  assert.equal(result.finalProof,false);
  const live=v43Fixture({buildResponse:()=>Response.json([])});
  const listed=await v43Step(live).step();
  assert.deepEqual(listed.buildSources,{state:"listed-empty"});
});
test("exact 403 without the specific valid proof never reaches durable claim",async()=>{
  for(const proof of [undefined,attestationFor({},planner),attestationFor({workspace:"tea-other"}),
    attestationFor({run:"wrong"}),attestationFor({manifestHash:"1".repeat(64)}),
    attestationFor({executorId:"outside-other-executor"}),attestationFor({status:"empty"}),
    attestationFor({featureObservationHash:""}),attestationFor({supportEvidenceHash:"2".repeat(64)}),
    attestationFor({observedAt:"2026-12-31T02:01:00Z"}),attestationFor({expiresAt:"2026-12-31T01:59:59Z"}),
    attestationFor({expiresAt:"2026-12-31T03:00:00Z"})]){
    const r=v43Step(v43Fixture(),{buildSourceAttestationEnvelope:proof});
    await assert.rejects(r.step(),/outer_/);
    assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
  }
});
test("a build source now visible, generic denial, wrong scope or later-page denial is not N/A",async()=>{
  for(const buildResponse of [
    u=>u.searchParams.has("cursor")?Response.json([]):Response.json([{buildSource:{id:"bld-source"},cursor:"page1"}]),
    ()=>new Response(null,{status:403}),
    ()=>Response.json({code:"insufficient_token_scope",message:"requires services.read"},{status:403}),
    ()=>new Response(null,{status:401}),
    u=>u.searchParams.has("cursor")?buildDenied():Response.json([{buildSource:{id:"bld-source"},cursor:"page1"}])
  ]) {
    const r=v43Step(v43Fixture({buildResponse}));
    await assert.rejects(r.step(),/outer_/);
    assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
  }
});
test("build-source N/A cannot excuse an unrelated inventory denial",async()=>{
  const r=v43Step(v43Fixture({otherResponse:u=>u.pathname==="/v1/postgres"?buildDenied():null}));
  await assert.rejects(r.step(),/outer_provider_read_unconfirmed/);
  assert.equal(r.claimed.size,0);assert.equal(r.deletes.length,0);
});
test("attestation swapped or expired after CAS consumes attempt without provider write",async()=>{
  const r=v43Step(v43Fixture());
  r.guard.claim=async()=>{
    Object.assign(r.options.buildSourceAttestationEnvelope,attestationFor({featureObservationHash:"c".repeat(64)}));return true;
  };
  await assert.rejects(r.step(),/outer_inventory_changed|outer_build_source_attestation_changed/);
  assert.equal(r.deletes.length,0);
  let t=v43Now;
  const r2=v43Step(v43Fixture(),{clock:()=>t,buildSourceAttestationEnvelope:attestationFor({expiresAt:"2026-12-31T02:00:05Z"})});
  r2.guard.claim=async()=>{t+=6000;return true;};
  await assert.rejects(r2.step(),/outer_build_source_attestation_stale/);
  assert.equal(r2.deletes.length,0);
});
test("registry authorization uses same fresh N/A proof and still requires service/disk absence",async()=>{
  const f=v43Fixture();clearServiceDisk(f);
  let writes=0;
  const opts=v43Step(f,{registryReleaseEnvelope:v43Release,deleteExact:async()=>{writes++;f.clearRegistry();}});
  const result=await outerRegistryRetirementStep(opts.options);
  assert.equal(result.buildSources.state,"not-applicable");
  assert.equal(result.finalProof,false);assert.equal(writes,1);
  const blocked=v43Step(v43Fixture(),{registryReleaseEnvelope:v43Release});
  await assert.rejects(outerRegistryRetirementStep(blocked.options),/outer_registry_service_disk_present/);
  assert.equal(blocked.claimed.size,0);
});
test("real executor passes independent N/A evidence through to strict preflight",async ctx=>{
  const {retireOne}=await import("../ops/recovery/outer-executor.mjs");
  const f=v43Fixture(),writes=[];
  ctx.mock.method(Date,"now",()=>v43Now);mockJournal(ctx);
  ctx.mock.method(globalThis,"fetch",async(raw,opts)=>{
    if(opts.method==="GET"){
      if(new URL(raw).pathname==="/v1/build-sources")return buildDenied();
      const res=await f.read(raw,opts);return res.status===200?Response.json(shiftObject(await res.json())):res;
    }
    writes.push(raw);return new Response(null,{status:204});
  });
  const r=await retireOne({...v43Step(f).options,journalTrust,journalCredentials,readKey:"fixture-read",deleteKey:"fixture-write"});
  assert.equal(r.buildSources.state,"not-applicable");
  assert.deepEqual(writes,["https://api.render.com/v1/services/"+services[0].id]);
});
