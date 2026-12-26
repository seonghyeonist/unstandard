// External library only. No CLI, schedule, or implicit credentials.
// Pool must be dedicated to the independent journal, never the app/controller.
// Use Pool.query (autocommit), never an enclosing transaction or a local file.
import {outerRetirementStep,outerReadAdapter,verifyManifest} from "./outer-retirement.mjs";

export function postgresGuard(pool){
  return {
    async claim({id,manifestHash,gateHash}){
      // The unique key survives new observer gates AND a re-signed manifest.
      const r=await pool.query(
        "INSERT INTO outer_guard.claims(target,manifest,gate) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [id,manifestHash,gateHash]);
      return r.command==="INSERT"&&r.rowCount===1;
    },
    async markAbsent(manifest,id,proof){
      const r=await pool.query(
        "INSERT INTO outer_guard.observations(target,manifest,proof) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [id,manifest,proof]);
      return r.command==="INSERT"&&(r.rowCount===0||r.rowCount===1);
    }
  };
}

// No caller-supplied path, method, origin, transport, clock or delay.
export async function retireOne({manifestEnvelope,gateEnvelope,trust,executorId,pool,readKey,deleteKey}){
  if(process.env.RENDER!==undefined||process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0"||
     !pool||typeof pool.query!=="function"||typeof pool.connect!=="function"||typeof pool.release==="function"||
     ![readKey,deleteKey].every(k=>typeof k==="string"&&/^[!-~]+$/.test(k))||readKey===deleteKey)
    throw Error("outer_executor_preflight_failed");
  const scope=verifyManifest(manifestEnvelope,trust);
  const provider=outerReadAdapter(scope,readKey);
  const targets=[...scope.manifest.services,...(scope.manifest.disk?[scope.manifest.disk]:[])];
  return outerRetirementStep({manifestEnvelope,gateEnvelope,trust,executorId,provider,guard:postgresGuard(pool),
    deleteExact:async action=>{
      const target=targets.find(t=>t.id===action.id&&t.role===action.role);
      if(!target||action.manifestHash!==scope.manifestHash) throw Error("outer_executor_target_failed");
      const path=(target.role==="disk"?"disks/":"services/")+target.id;
      const res=await fetch("https://api.render.com/v1/"+path,{
        method:"DELETE",redirect:"error",signal:AbortSignal.timeout(7000),
        headers:{authorization:"Bearer "+deleteKey,accept:"application/json"}});
      if(res.status!==204) throw Error("outer_delete_unconfirmed");
    }});
}
