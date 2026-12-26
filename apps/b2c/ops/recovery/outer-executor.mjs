// External library only. No CLI, schedule, or implicit credentials.
// Only a freshly constructed, pinned and verified independent journal can grant CAS.
import {outerRetirementStep,outerReadAdapter,verifyManifest} from "./outer-retirement.mjs";
import {postgresGuard} from "./outer-journal.mjs";

// No caller-supplied path, method, origin, transport, clock or delay.
export async function retireOne({manifestEnvelope,gateEnvelope,trust,executorId,journalTrust,journalCredentials,pool,readKey,deleteKey}){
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
    return await outerRetirementStep({manifestEnvelope,gateEnvelope,trust,executorId,provider,guard,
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
