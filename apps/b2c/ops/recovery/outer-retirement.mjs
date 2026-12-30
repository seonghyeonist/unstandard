// Independent bootstrap retirement support. No executable DELETE transport.
// It is intentionally NOT run by the Render controller or by product CI.
import {createHash,createPublicKey,verify} from "node:crypto";

export const OUTER_WORKSPACE="tea-dcm80n61egvs73dgg64g";
const PROJECT="prj-dcn0ubcipgvc73au2rmg";
const EXPECTED_ENV="evm-dcn0ubcipgvc73au2rn0";
const REGION="ohio", DAY=86400000, RESERVATION=300000, FRESH=600000;
// Human platform support confirmed absence and disabled creation for this exact
// workspace. Pin only the normalized response digest, not the private email.
const BUILD_SOURCE_SUPPORT_HASH="a826a5eb2a0b5f3998723e43eba8f16c6681d6aff26d92b377ffba9fc71f7599";
const BUILD_SOURCE_CHECKED_AT="2026-12-30T19:49:00Z", BUILD_SOURCE_SUPPORT_MAX_AGE=7*DAY;
const BUILD_SOURCE_SCOPE_MESSAGE="Your API key lacks required permissions. This endpoint requires at least the following scopes: buildsources.read.";
class BuildSourceScopeUnavailable extends Error {}
const sha=/^[a-f0-9]{64}$/, revision=/^[a-f0-9]{40}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ids={cron:/^crn-[a-z0-9]{20}$/,gateway:/^srv-[a-z0-9]{20}$/,database:/^srv-[a-z0-9]{20}$/,disk:/^dsk-[a-z0-9]{20}$/};
const types={cron:"cron_job",gateway:"web_service",database:"private_service"};
const prefixes={cron:"unstandard-retire-",gateway:"unstandard-control-",database:"unstandard-control-db-"};
const roles=["cron","gateway","database"];
const evidenceFields=["allDescendantAbsence","ledgerArchive","roleWithdrawal","innerKeyWithdrawal",
  "schedulerQuiescence","providerSighting","outsideFence","billingReconciliation"];
const ordered=["cron","gateway","disk","database"];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const invalid=(code)=>{throw Error(code);};
const iso=s=>typeof s==="string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(s) && Number.isFinite(Date.parse(s)) &&
  new Date(Date.parse(s)).toISOString().slice(0,19)===s.slice(0,19);
const time=s=>iso(s)?Date.parse(s):invalid("outer_time_invalid");
const plain=o=>o && typeof o==="object" && Object.getPrototypeOf(o)===Object.prototype;
const exact=(obj,keys)=>plain(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const list=o=>Array.isArray(o)?o:invalid("outer_inventory_invalid");
const equalSet=(a,b)=>Array.isArray(a)&&a.length===b.length&&new Set(a).size===a.length&&a.every(x=>b.includes(x));
const digest=b=>createHash("sha256").update(b).digest("hex");
export function canonical(o) {
  if (o===null || typeof o==="boolean" || typeof o==="string" || Number.isSafeInteger(o)) return JSON.stringify(o);
  if (Array.isArray(o)) return "["+o.map(canonical).join(",")+"]";
  if (plain(o)) return "{"+Object.keys(o).sort().map(k=>JSON.stringify(k)+":"+canonical(o[k])).join(",")+"}";
  return invalid("outer_canonical_invalid");
}
const hash=o=>digest(canonical(o));
const keyFingerprint=key=>digest(key.export({type:"spki",format:"der"}));
function trustedKey(pem,pin) {
  if(typeof pem!=="string"||!/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/.test(pem)||!sha.test(pin??"")) invalid("outer_trust_invalid");
  const key=createPublicKey(pem);
  if(key.asymmetricKeyType!=="ed25519"||keyFingerprint(key)!==pin) invalid("outer_trust_invalid");
  return key;
}
function signed(envelope,key,purpose) {
  if(!exact(envelope,["payload","signature"])||typeof envelope.signature!=="string"||
      !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) invalid("outer_signature_invalid");
  const bytes=Buffer.from(envelope.signature,"base64");
  if(bytes.length!==64||bytes.toString("base64")!==envelope.signature||
      !verify(null,Buffer.from(purpose+"\n"+canonical(envelope.payload)),key,bytes)) invalid("outer_signature_invalid");
  return envelope.payload;
}
function validReservation(obj,started,deadline) {
  const reserved=time(obj.reservedAt),created=time(obj.createdAt);
  if(reserved<started||created<reserved||created>=reserved+RESERVATION||created>=deadline)
    invalid("outer_reservation_invalid");
}
function serviceTarget(s,suffix,started,deadline) {
  if(!exact(s,["role","id","name","reservedAt","createdAt","imagePath","registryCredentialId"]) ||
      typeof s.id!=="string"||!roles.includes(s.role)||!ids[s.role].test(s.id)||s.name!==prefixes[s.role]+suffix||
      typeof s.imagePath!=="string"||!/^[-a-z0-9.]+\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(s.imagePath)||
      typeof s.registryCredentialId!=="string"||!/^[-a-zA-Z0-9]{8,80}$/.test(s.registryCredentialId))
    invalid("outer_service_manifest_invalid");
  validReservation(s,started,deadline);
}
export function verifyManifest(envelope,trust) {
  const planner=trustedKey(trust.plannerPublicKey,trust.plannerFingerprint);
  const observer=trustedKey(trust.observerPublicKey,trust.observerFingerprint);
  if(keyFingerprint(planner)===keyFingerprint(observer)) invalid("outer_separation_invalid");
  const m=signed(envelope,planner,"unstandard-outer-manifest-v1");
  if(!exact(m,["version","workspace","project","environment","region","run","suffix","revision","startedAt","deadline",
    "services","disk","registryCredentials"])||m.version!==1||m.workspace!==OUTER_WORKSPACE||
      m.project!==PROJECT||m.environment!==EXPECTED_ENV||m.region!==REGION||!uuid.test(m.run)||
      typeof m.suffix!=="string"||!/^([a-f0-9]{16,32})$/.test(m.suffix)||
      !m.run.replaceAll("-","").startsWith(m.suffix)||!revision.test(m.revision)) invalid("outer_manifest_scope_invalid");
  const start=time(m.startedAt), deadline=time(m.deadline);
  if(deadline<=start||deadline-start>DAY) invalid("outer_deadline_invalid");
  if(!Array.isArray(m.services)||m.services.length>3||
      new Set(m.services.map(s=>s?.role)).size!==m.services.length||
      new Set(m.services.map(s=>s?.id)).size!==m.services.length) invalid("outer_services_invalid");
  for(const s of m.services) serviceTarget(s,m.suffix,start,deadline);
  const db=m.services.find(s=>s.role==="database");
  if(m.disk!==null) {
    const d=m.disk;
    if(!db||!exact(d,["role","id","name","serviceId","mountPath","sizeGB","reservedAt","createdAt"])||
        d.role!=="disk"||typeof d.id!=="string"||!ids.disk.test(d.id)||d.name!=="control-ledger"||d.serviceId!==db.id||
        d.mountPath!=="/var/lib/postgresql/data"||d.sizeGB!==1) invalid("outer_disk_manifest_invalid");
    validReservation(d,start,deadline);
    if(time(d.createdAt)<time(db.createdAt)) invalid("outer_disk_manifest_invalid");
  }
  if(!Array.isArray(m.registryCredentials)||m.registryCredentials.length>3||
      new Set(m.registryCredentials.map(r=>r?.id)).size!==m.registryCredentials.length)
    invalid("outer_registry_manifest_invalid");
  for(const r of m.registryCredentials) {
    // Render's credential object lacks owner ID and createdAt. Record exact
    // observed metadata only; this is never automatic deletion authority.
    if(!exact(r,["id","name","registry","updatedAt"])||typeof r.id!=="string"||!/^[-a-zA-Z0-9]{8,80}$/.test(r.id)||
        typeof r.name!=="string"||!r.name.startsWith("unstandard-registry-"+m.suffix+"-")||
        !["GITHUB","DOCKER","GITLAB","GOOGLE_ARTIFACT","AWS_ECR"].includes(r.registry)||!iso(r.updatedAt))
      invalid("outer_registry_manifest_invalid");
  }
  if(m.services.some(s=>!m.registryCredentials.some(r=>r.id===s.registryCredentialId)))
    invalid("outer_registry_manifest_invalid");
  const freeze=o=>{if(o&&typeof o==="object"){for(const v of Object.values(o))freeze(v);Object.freeze(o);}return o;};
  const immutable=freeze(JSON.parse(canonical(m)));
  return Object.freeze({manifest:immutable,manifestHash:hash(immutable),observer});
}
function targetList(m) {
  const all=[...m.services,...(m.disk?[m.disk]:[])];
  return ordered.flatMap(role=>all.filter(x=>x.role===role));
}
function verifyGate(envelope,scope,now) {
  const g=signed(envelope,scope.observer,"unstandard-outer-gate-v1");
  if(!exact(g,["version","manifestHash","run","observedAt","expiresAt","executorId","seenIds","evidence","arm"])||
      g.version!==1||g.manifestHash!==scope.manifestHash||g.run!==scope.manifest.run||
      typeof g.executorId!=="string"||!/^outside-[a-z0-9-]{8,64}$/.test(g.executorId)||
      !equalSet(g.seenIds,targetList(scope.manifest).map(x=>x.id))||
      !exact(g.evidence,evidenceFields)||evidenceFields.some(k=>typeof g.evidence[k]!=="string"||!sha.test(g.evidence[k])))
    invalid("outer_gate_invalid");
  const seen=time(g.observedAt),expires=time(g.expiresAt);
  if(!Number.isSafeInteger(now)||targetList(scope.manifest).some(t=>seen<time(t.createdAt))||seen<time(scope.manifest.startedAt)||seen>now||expires<=now||expires-seen>FRESH)
    invalid("outer_gate_stale");
  // The reservation predates provider IDs. The later observer signature binds
  // this receipt to the exact manifest, sightings and executor, not just a run.
  const arm=signed(g.arm,scope.observer,"unstandard-outer-arm-v1");
  const fields=["workspace","project","environment","region","run","suffix","revision","startedAt","deadline"];
  if(!exact(arm,[...fields,"provider","executorId","armedAt","scheduleDigest"])||
      arm.provider!=="render"||arm.executorId!==g.executorId||
      fields.some(k=>arm[k]!==scope.manifest[k])||
      typeof arm.scheduleDigest!=="string"||!sha.test(arm.scheduleDigest)||
      time(arm.armedAt)>=time(arm.startedAt)||now>=time(arm.deadline))
    invalid("outer_arm_invalid");
  return {gate:g,gateHash:hash(g)};
}
// The support observation is not timeless and 403 never proves absence.
// Independent observer must freshly inspect feature availability and attest
// exact run/manifest/executor. A signature binds the evidence digest, not truth.
function verifyBuildSourceAttestation(envelope,scope,executorId,now) {
  if(envelope===undefined) return null;
  const a=signed(envelope,scope.observer,"unstandard-outer-build-source-na-v1");
  const fields=["version","workspace","manifestHash","run","executorId","status",
    "supportCheckedAt","supportEvidenceHash","featureObservationHash","observedAt","expiresAt"];
  if(!exact(a,fields)||a.version!==1||a.workspace!==OUTER_WORKSPACE||
      a.workspace!==scope.manifest.workspace||a.manifestHash!==scope.manifestHash||
      a.run!==scope.manifest.run||a.executorId!==executorId||
      typeof executorId!=="string"||!/^outside-[a-z0-9-]{8,64}$/.test(executorId)||
      a.status!=="feature-disabled-no-linked-or-standalone"||
      a.supportCheckedAt!==BUILD_SOURCE_CHECKED_AT||a.supportEvidenceHash!==BUILD_SOURCE_SUPPORT_HASH||
      typeof a.featureObservationHash!=="string"||!sha.test(a.featureObservationHash))
    invalid("outer_build_source_attestation_invalid");
  const checked=time(a.supportCheckedAt),seen=time(a.observedAt),expires=time(a.expiresAt);
  if(!Number.isSafeInteger(now)||seen<checked||seen>now||expires<=now||expires-seen>FRESH||
      expires>time(scope.manifest.deadline)||expires-checked>BUILD_SOURCE_SUPPORT_MAX_AGE)
    invalid("outer_build_source_attestation_stale");
  return hash(a);
}
// A short page is not proof of completeness. Require a terminal empty page
// for cursor endpoints, even when the first page contains only one row.
// Cap work well above the tiny expected synthetic inventory; ambiguity fails closed.
const pageLimit=8, rowLimit=100;
function getUnpaginatedRows(rows) {
  if(!Array.isArray(rows)||rows.length>=rowLimit||rows.some(row=>!plain(row)))
    invalid("outer_inventory_incomplete");
  return rows;
}
// Render support confirmed registrycredentials is the exception: one raw array,
// no cursor, ownerId + limit=100, fewer than 100 is the full inventory.
// Never narrow by name: an unrelated credential must remain visible to the gate.
function getRegistryRows(rows) {
  const items=getUnpaginatedRows(rows), seen=new Set();
  for(const item of items) {
    if(typeof item.id!=="string"||!/^[-a-zA-Z0-9]{8,80}$/.test(item.id)||seen.has(item.id))
      invalid("outer_inventory_invalid");
    seen.add(item.id);
  }
  return items;
}
// Read-only raw API; no generic method / delete endpoint is exposed.
export function outerReadAdapter(scope,key,request=fetch) {
  if(scope?.manifest?.workspace!==OUTER_WORKSPACE||typeof key!=="string"||!key||process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0") invalid("outer_read_key_required");
  const allowedServices=new Set(scope.manifest.services.map(s=>s.id));
  const allowedDisk=scope.manifest.disk?.id;
  const allowedRegistry=new Set(scope.manifest.registryCredentials.map(r=>r.id));
  const url="https://api.render.com/v1/";
  const params=new URLSearchParams({ownerId:OUTER_WORKSPACE,limit:"100"});
  const serviceParams=new URLSearchParams(params);serviceParams.set("includePreviews","true");
  async function call(path,absence=false,firstBuildSourcePage=false) {
    const res=await request(url+path,{method:"GET",redirect:"error",headers:{authorization:"Bearer "+key,accept:"application/json"},
      signal:AbortSignal.timeout(7000)});
    if(absence&&(res.status===404||res.status===410)) return null;
    if(firstBuildSourcePage&&res.status===403) {
      let denied;
      try {denied=await res.json();} catch {/* unclassified denial remains fail-closed */}
      if(plain(denied)&&denied.code==="insufficient_token_scope"&&denied.message===BUILD_SOURCE_SCOPE_MESSAGE)
        throw new BuildSourceScopeUnavailable("outer_build_source_scope_unavailable");
    }
    if(res.status!==200) invalid("outer_provider_read_unconfirmed");
    const data=await res.json();
    // Only the explicit 404/410 branch may produce the absence sentinel.
    if(absence&&!plain(data)) invalid("outer_provider_read_unconfirmed");
    return data;
  }
  async function lists(path,field,p=params) {
    const query=new URLSearchParams(p);
    const result=[], cursors=new Set(), ids=new Set();
    for(let page=0;page<pageLimit;page++) {
      const rows=await call(path+"?"+query,false,path==="build-sources"&&page===0);
      if(!Array.isArray(rows)||rows.length>=rowLimit||result.length+rows.length>=rowLimit)
        invalid("outer_inventory_incomplete");
      if(rows.length===0) return result;
      for(const row of rows) {
        const item=field?row?.[field]:row;
        if(!plain(row)||!plain(item)||typeof item.id!=="string"||!item.id||ids.has(item.id))
          invalid("outer_inventory_invalid");
        const cursor=row.cursor;
        if(typeof cursor!=="string"||!cursor.trim()||cursor.length>2048||cursors.has(cursor))
          invalid("outer_inventory_incomplete");
        cursors.add(cursor);ids.add(item.id);result.push(item);
      }
      query.set("cursor",rows.at(-1).cursor);
    }
    invalid("outer_inventory_incomplete");
  }
  return {
    owner:()=>call("owners/"+OUTER_WORKSPACE),
    project:()=>call("projects/"+PROJECT),
    environment:()=>call("environments/"+EXPECTED_ENV),
    projects:()=>lists("projects","project"),
    services:()=>lists("services","service",serviceParams),
    disks:()=>lists("disks","disk"),
    registry:async()=>getRegistryRows(await call("registrycredentials?"+params)),
    managedPostgres:()=>lists("postgres","postgres"),
    keyValue:()=>lists("key-value","keyValue"),
    workflows:()=>lists("workflows","workflow"),
    blueprints:()=>lists("blueprints","blueprint"),
    envGroups:()=>lists("env-groups","envGroup"),
    buildSources:()=>lists("build-sources","buildSource"),
    dedicatedIps:async()=>getUnpaginatedRows(await call("dedicated-ips?"+new URLSearchParams({ownerId:OUTER_WORKSPACE}))),
    service:(id)=>{if(!allowedServices.has(id)||(!ids.cron.test(id)&&!ids.gateway.test(id))) invalid("outer_invalid_id");return call("services/"+id,true);},
    disk:(id)=>{if(id!==allowedDisk||!ids.disk.test(id)) invalid("outer_invalid_id");return call("disks/"+id,true);},
    registryDetail:(id)=>{if(!allowedRegistry.has(id)||!/^[-a-zA-Z0-9]{8,80}$/.test(id))invalid("outer_invalid_id");return call("registrycredentials/"+id,true);},
  };
}
const checkService=(item,target,requireSuspension=false)=>{
  if(!item||item.id!==target.id||item.name!==target.name||item.createdAt!==target.createdAt||
      item.ownerId!==OUTER_WORKSPACE||item.environmentId!==EXPECTED_ENV||item.type!==types[target.role]||
      item.serviceDetails?.region!==REGION||item.serviceDetails?.runtime!=="image"||
      item.imagePath!==target.imagePath||item.registryCredential?.id!==target.registryCredentialId||
      item.autoDeploy!=="no"||(item.autoDeployTrigger!==undefined&&item.autoDeployTrigger!=="off")||item.buildSourceId||
      (requireSuspension&&item.suspended!=="suspended")) invalid("outer_service_identity_mismatch");
};
const checkDisk=(item,target)=>{
  if(!item||item.id!==target.id||item.name!==target.name||item.createdAt!==target.createdAt||
      item.serviceId!==target.serviceId||item.mountPath!==target.mountPath||item.sizeGB!==target.sizeGB)
    invalid("outer_disk_identity_mismatch");
};
const checkRegistry=(item,target)=>{
  if(!item||item.id!==target.id||item.name!==target.name||item.registry!==target.registry||
      item.updatedAt!==target.updatedAt) invalid("outer_registry_identity_mismatch");
};
export async function inspectOuter(scope,provider,requireSuspension=false,
  {buildSourceAttestationEnvelope,executorId,clock=Date.now}={}) {
  const m=scope.manifest;
  const proof=()=>buildSourceAttestationEnvelope===undefined?null:verifyBuildSourceAttestation(buildSourceAttestationEnvelope,scope,executorId,clock());
  const initialProof=proof();
  const owner=await provider.owner(), project=await provider.project(), environment=await provider.environment();
  const projects=list(await provider.projects());
  if(owner?.id!==OUTER_WORKSPACE||owner?.name!=="unstandard-synthetic-control"||
      project?.id!==PROJECT||project.name!=="unstandard-rehearsal"||project.owner?.id!==OUTER_WORKSPACE||
      !equalSet(project.environmentIds,[EXPECTED_ENV])||projects.length!==1||
      projects[0]?.id!==PROJECT||projects[0]?.owner?.id!==OUTER_WORKSPACE||
      environment?.id!==EXPECTED_ENV||environment.name!=="synthetic"||environment.projectId!==PROJECT||
      !equalSet(environment.databasesIds,[])||!equalSet(environment.redisIds,[])||!equalSet(environment.envGroupIds,[]))
    invalid("outer_provider_scope_mismatch");
  for(const fn of ["managedPostgres","keyValue","workflows","blueprints","envGroups","dedicatedIps"])
    if(list(await provider[fn]()).length) invalid("outer_unexpected_workspace_asset");
  let buildSources={state:"listed-empty"};
  try {
    if(list(await provider.buildSources()).length) invalid("outer_unexpected_workspace_asset");
  } catch(error) {
    if(!(error instanceof BuildSourceScopeUnavailable)) throw error;
    if(initialProof===null) invalid("outer_provider_read_unconfirmed");
    if(proof()!==initialProof) invalid("outer_build_source_attestation_changed");
    buildSources={state:"not-applicable",attestationHash:initialProof};
  }
  const services=list(await provider.services()), disks=list(await provider.disks()), registry=list(await provider.registry());
  if(!equalSet(environment.serviceIds,services.map(s=>s?.id))) invalid("outer_inventory_disagreement");
  if(services.some(s=>!m.services.some(t=>t.id===s?.id))||
      disks.some(d=>!m.disk||d?.id!==m.disk.id)||
      registry.some(r=>!m.registryCredentials.some(t=>t.id===r?.id))) invalid("outer_unexpected_workspace_asset");
  const targets=[];
  for(const t of targetList(m)) {
    const isDisk=t.role==="disk";
    const found=(isDisk?disks:services).filter(x=>x?.id===t.id);
    if(found.length>1) invalid("outer_inventory_ambiguous");
    const detail=await provider[isDisk?"disk":"service"](t.id);
    if(found.length===1) {
      if(isDisk) {
        // Disk API lacks an owner field; never touch a detached or orphan disk.
        if(!services.some(s=>s.id===t.serviceId)) invalid("outer_disk_parent_not_observed");
        checkDisk(found[0],t);checkDisk(detail,t);
      } else {checkService(found[0],t,requireSuspension);checkService(detail,t,requireSuspension);}
      targets.push({id:t.id,role:t.role,state:"present"});
    } else {
      if(detail!==null) invalid("outer_inventory_disagreement");
      targets.push({id:t.id,role:t.role,state:"missing-unconfirmed"});
    }
  }
  const registryState=[];
  for(const t of m.registryCredentials) {
    const found=registry.filter(x=>x?.id===t.id);
    if(found.length>1) invalid("outer_registry_ambiguous");
    const detail=await provider.registryDetail(t.id);
    if(found.length===1) {checkRegistry(found[0],t);checkRegistry(detail,t);}
    else if(detail!==null) invalid("outer_registry_disagreement");
    registryState.push({id:t.id,state:found.length?"present":"missing-external-proof-required"});
  }
  if(proof()!==initialProof) invalid("outer_build_source_attestation_changed");
  return {manifestHash:scope.manifestHash,buildSources,targets,registry:registryState};
}
// A future external executor supplies durable CAS and a provider-approved
// exact action function. This module deliberately contains no network DELETE.
// A controller, public CI job, or local file cannot satisfy those contracts.
export async function outerRetirementStep({manifestEnvelope,gateEnvelope,buildSourceAttestationEnvelope,trust,provider,guard,deleteExact,executorId,clock=Date.now,wait=sleep}) {
  const scope=verifyManifest(manifestEnvelope,trust);
  let previous=0;
  const currentTime=()=>{
    const value=clock();
    if(!Number.isSafeInteger(value)||value<previous) invalid("outer_clock_invalid");
    previous=value;
    return value;
  };
  const checked=verifyGate(gateEnvelope,scope,currentTime());
  const buildProof=()=>buildSourceAttestationEnvelope===undefined?null:verifyBuildSourceAttestation(buildSourceAttestationEnvelope,scope,executorId,currentTime());
  const buildSourceProof=buildProof();
  const inspect=()=>inspectOuter(scope,provider,true,{buildSourceAttestationEnvelope,executorId,clock:currentTime});
  function recheck(){
    if(verifyGate(gateEnvelope,scope,currentTime()).gateHash!==checked.gateHash) invalid("outer_gate_changed");
    if(buildProof()!==buildSourceProof)
      invalid("outer_build_source_attestation_changed");
  }
  if(executorId!==checked.gate.executorId||typeof guard?.claim!=="function"||
      typeof guard?.markAbsent!=="function"||typeof deleteExact!=="function") invalid("outer_executor_unarmed");
  const first=await inspect();
  await wait(1500);
  const second=await inspect();
  if(hash(first)!==hash(second)) invalid("outer_inventory_changed");
  const still=verifyGate(gateEnvelope,scope,currentTime());
  if(still.gateHash!==checked.gateHash) invalid("outer_gate_changed");
  const deadline=time(scope.manifest.deadline);
  const result={manifestHash:scope.manifestHash,
    registry:second.registry,buildSources:second.buildSources,verifiedAbsent:[],finalProof:false};
  // A remote write or its acknowledgement can cross the deadline after
  // inventory. Report late reconciliation even if a claim was already spent.
  const finish=action=>({...result,action,breached:currentTime()>=deadline});
  for(const t of targetList(scope.manifest)) {
    recheck();
    if(second.targets.find(x=>x.id===t.id)?.state==="missing-unconfirmed") {
      // A signed outside sighting plus two complete list/detail observations
      // are needed. This marks only service/disk absence, never all-in PASS.
      if(await guard.markAbsent(scope.manifestHash,t.id,hash([first,second,still.gateHash]))!==true)
        invalid("outer_external_absence_not_persisted");
      result.verifiedAbsent.push(t.id);continue;
    }
    const action=Object.freeze({method:"DELETE",path:(t.role==="disk"?"disks/":"services/")+t.id,
      manifestHash:scope.manifestHash,gateHash:still.gateHash,role:t.role,id:t.id});
    // Durable CAS reserves exactly this deletion before any external write.
    // An uncertain acknowledgement or loss burns the attempt; no blind retry.
    if(await guard.claim(action)!==true) return finish({role:t.role,id:t.id,state:"already-reserved-no-retry"});
    const final=await inspect();
    recheck();
    if(hash(final)!==hash(second)) invalid("outer_inventory_changed_after_claim");
    let state="delete-unconfirmed";
    try { await deleteExact(action);state="delete-requested-unconfirmed"; } catch { /* reconcile later */ }
    return finish({role:t.role,id:t.id,state});
  }
  return finish(null); // All scoped service/disk list/detail absent, unrelated provider proof still outstanding.
}

// A registry credential is not a service/disk. It has no ownerId or createdAt
// in the Render response, and the service-write key cannot necessarily remove
// it. Only a separate, fresh observer release can bind the missing provenance
// and authorize the exact action. The observer must verify the receipt originals
// independently; signatures over hashes do not establish their truth.
const registryId=/^rgc-[a-z0-9]{20}$/;
function verifyRegistryRelease(envelope,scope,outer,now) {
  const r=signed(envelope,scope.observer,"unstandard-outer-registry-release-v1");
  const fields=["version","manifestHash","outerGateHash","run","executorId","target","reservedAt",
    "creationObservedAt","observedAt","expiresAt","preCreateInventoryHash","creationReceiptHash",
    "upstreamWithdrawalHash","serviceDiskAbsenceHash"];
  if(!exact(r,fields)||r.version!==1||r.manifestHash!==scope.manifestHash||r.outerGateHash!==outer.gateHash||
      r.run!==scope.manifest.run||r.executorId!==outer.gate.executorId||
      !exact(r.target,["id","name","registry","updatedAt"])||!registryId.test(r.target.id??"")||
      [r.preCreateInventoryHash,r.creationReceiptHash,r.upstreamWithdrawalHash,r.serviceDiskAbsenceHash]
        .some(x=>typeof x!=="string"||!sha.test(x))) invalid("outer_registry_release_invalid");
  const target=scope.manifest.registryCredentials.find(t=>t.id===r.target.id);
  if(!target||canonical(target)!==canonical(r.target)) invalid("outer_registry_release_target_mismatch");
  const reserved=time(r.reservedAt),updated=time(target.updatedAt),creationSeen=time(r.creationObservedAt),
    observed=time(r.observedAt),expires=time(r.expiresAt),deadline=time(scope.manifest.deadline);
  if(reserved<time(scope.manifest.startedAt)||updated<reserved||updated>=reserved+RESERVATION||
      creationSeen<updated||creationSeen>=reserved+RESERVATION||observed<creationSeen||
      observed<time(outer.gate.observedAt)||observed>now||expires<=now||expires-observed>FRESH||expires>deadline)
    invalid("outer_registry_release_stale");
  return Object.freeze({target,releaseHash:hash(r)});
}

// Registry release is deliberately not wired into outerRetirementStep. It
// can run only after the independent observer has verified all service/disk
// absence, the original creation receipt and upstream-key withdrawal. It uses
// the same full inventory/read fail-closed policy (including build sources).
export async function outerRegistryRetirementStep({manifestEnvelope,gateEnvelope,registryReleaseEnvelope,buildSourceAttestationEnvelope,
  trust,provider,guard,deleteExact,executorId,clock=Date.now,wait=sleep}) {
  const scope=verifyManifest(manifestEnvelope,trust);
  let previous=0;
  const now=()=>{
    const value=clock();
    if(!Number.isSafeInteger(value)||value<previous) invalid("outer_clock_invalid");
    previous=value;return value;
  };
  const check=()=>{
    const t=now(),outer=verifyGate(gateEnvelope,scope,t);
    if(outer.gate.executorId!==executorId) invalid("outer_executor_unarmed");
    return verifyRegistryRelease(registryReleaseEnvelope,scope,outer,t);
  };
  const release=check();
  const buildProof=()=>buildSourceAttestationEnvelope===undefined?null:verifyBuildSourceAttestation(buildSourceAttestationEnvelope,scope,executorId,now());
  const buildSourceProof=buildProof();
  if(typeof guard?.claim!=="function"||typeof guard?.markAbsent!=="function"||typeof deleteExact!=="function")
    invalid("outer_executor_unarmed");
  const recheck=()=>{
    if(check().releaseHash!==release.releaseHash) invalid("outer_registry_release_changed");
    if(buildProof()!==buildSourceProof) invalid("outer_build_source_attestation_changed");
  };
  const inspect=async()=>{
    const result=await inspectOuter(scope,provider,true,{buildSourceAttestationEnvelope,executorId,clock:now});
    if(result.targets.some(t=>t.state!=="missing-unconfirmed")) invalid("outer_registry_service_disk_present");
    if(!result.registry.some(t=>t.id===release.target.id)) invalid("outer_registry_release_target_mismatch");
    return result;
  };
  const first=await inspect();await wait(1500);const second=await inspect();
  recheck();
  if(hash(first)!==hash(second)) invalid("outer_inventory_changed");
  const id=release.target.id;
  const result={manifestHash:scope.manifestHash,registryId:id,buildSources:second.buildSources,finalProof:false};
  const finish=state=>({...result,state,breached:now()>=time(scope.manifest.deadline)});
  if(second.registry.find(t=>t.id===id).state==="missing-external-proof-required") {
    if(await guard.markAbsent(scope.manifestHash,id,hash([first,second,release.releaseHash]))!==true)
      invalid("outer_external_absence_not_persisted");
    return finish("registry-absence-observed");
  }
  const action=Object.freeze({method:"DELETE",path:"registrycredentials/"+id,id,role:"registry",
    manifestHash:scope.manifestHash,gateHash:release.releaseHash});
  if(await guard.claim(action)!==true) return finish("already-reserved-no-retry");
  const final=await inspect();recheck();
  if(hash(final)!==hash(second)) invalid("outer_inventory_changed_after_claim");
  let state="delete-unconfirmed";
  try{await deleteExact(action);state="delete-requested-unconfirmed";}catch{/* no blind repeat */}
  return finish(state);
}
