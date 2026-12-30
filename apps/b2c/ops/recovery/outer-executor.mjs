// External library only. No CLI, schedule, or implicit credentials.
// Only a freshly constructed, pinned and verified independent journal can grant CAS.
import {outerRetirementStep,outerRegistryRetirementStep,outerReadAdapter,verifyManifest} from "./outer-retirement.mjs";
import {postgresGuard} from "./outer-journal.mjs";

// No caller-supplied path, method, origin, transport, clock or delay.
export async function retireOne({manifestEnvelope,gateEnvelope,buildSourceAttestationEnvelope,trust,executorId,journalTrust,journalCredentials,pool,readKey,deleteKey}){
  if(process.env.RENDER!==undefined||process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0"||
     pool!==undefined||
     ![readKey,deleteKey].every(k=>typeof k==="string"&&/^[!-~]+$/.test(k))||readKey===deleteKey)
    throw Error("outer_executor_preflight_failed");
  const scope=verifyManifest(manifestEnvelope,trust);
  const provider=outerReadAdapter(scope,readKey);
  const targets=[...scope.manifest.services,...(scope.manifest.disk?[scope.manifest.disk]:[])];
  const guard=postgresGuard(journalTrust,journalCredentials);
  try {
    await guard.preflight();
    return await outerRetirementStep({manifestEnvelope,gateEnvelope,buildSourceAttestationEnvelope,trust,executorId,provider,guard,
    deleteExact:async action=>{
      const target=targets.find(t=>t.id===action.id&&t.role===action.role);
      if(!target||action.manifestHash!==scope.manifestHash) throw Error("outer_executor_target_failed");
      const path=(target.role==="disk"?"disks/":"services/")+target.id;
      const res=await fetch("https://api.render.com/v1/"+path,{
        method:"DELETE",redirect:"error",signal:AbortSignal.timeout(7000),
        headers:{authorization:"Bearer "+deleteKey,accept:"application/json"}});
      if(res.status!==204) throw Error("outer_delete_unconfirmed");
    }});
  } finally {await guard.close();}
}

// Separate short-lived workspace registry-write key, not a normal service
// writer. The actual request is constrained to a manifest- and release-bound
// credential; no write is possible through the reader or a caller-supplied URL.
export async function retireRegistryOne({manifestEnvelope,gateEnvelope,registryReleaseEnvelope,buildSourceAttestationEnvelope,trust,
  executorId,journalTrust,journalCredentials,pool,readKey,registryDeleteKey}) {
  if(process.env.RENDER!==undefined||process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0"||pool!==undefined||
      ![readKey,registryDeleteKey].every(k=>typeof k==="string"&&/^[!-~]+$/.test(k))||readKey===registryDeleteKey)
    throw Error("outer_executor_preflight_failed");
  const scope=verifyManifest(manifestEnvelope,trust);
  const provider=outerReadAdapter(scope,readKey);
  const guard=postgresGuard(journalTrust,journalCredentials);
  try {
    await guard.preflight();
    return await outerRegistryRetirementStep({manifestEnvelope,gateEnvelope,registryReleaseEnvelope,buildSourceAttestationEnvelope,trust,
      executorId,provider,guard,deleteExact:async action=>{
        if(action.method!=="DELETE"||action.role!=="registry"||!/^rgc-[a-z0-9]{20}$/.test(action.id)||
            action.path!=="registrycredentials/"+action.id||action.manifestHash!==scope.manifestHash||
            !scope.manifest.registryCredentials.some(t=>t.id===action.id)) throw Error("outer_executor_target_failed");
        const res=await fetch("https://api.render.com/v1/registrycredentials/"+action.id,{
          method:"DELETE",redirect:"error",signal:AbortSignal.timeout(7000),
          headers:{authorization:"Bearer "+registryDeleteKey,accept:"application/json"}});
        if(res.status!==204) throw Error("outer_delete_unconfirmed");
      }});
  } finally {await guard.close();}
}
