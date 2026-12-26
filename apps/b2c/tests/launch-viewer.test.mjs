import test from "node:test";
import assert from "node:assert/strict";
import {assertLaunchViewerPrecreate} from "../ops/recovery/launch-viewer.mjs";

const actorUserId="11111111-1111-1111-1111-111111111111";
const actorMemberId="22222222-2222-2222-2222-222222222222";
const observerUserId="33333333-3333-3333-3333-333333333333";
function fixture(){
  const org="org-example"; const protectedIds=["existing-1","existing-2","existing-3","existing-4"];
  const reservation={org,protectedIds,actorUserId,actorMemberId,observerUserId};
  const actor={org,auth:{account_id:actorUserId,auth_method:"api_key_user"},user:{id:actorUserId},
    activeComplete:true,recoverableComplete:true,recoverable:[],
    active:protectedIds.map(id=>({id,org_id:org,effective_project_permission:"VIEWER"}))};
  const observer={org,auth:{account_id:observerUserId,auth_method:"oauth"},user:{id:observerUserId},
    readOnly:true,activeComplete:true,recoverableComplete:true,recoverable:[],
    active:protectedIds.map(id=>({id,org_id:org})),
    memberships:protectedIds.map(projectId=>({projectId,complete:true,data:[
      {user_id:actorUserId,member_id:actorMemberId,org_role:"viewer",project_role:"viewer",
        effective_project_permission:"VIEWER",grant_source:"org_role_default",org_default_project_permission:"VIEWER"},
      {user_id:observerUserId,org_role:"admin",project_role:"admin"}]}))};
  return [reservation,actor,observer];
}
test("metadata gate accepts verified Viewer shape; does not authorize any action",()=>{
  const result=assertLaunchViewerPrecreate(...fixture());
  assert.equal(result.mode,"metadata_only");
  assert.equal(result.protectedIds.length,4);
});
const defects={
  "org API key":x=>x[1].auth.auth_method="api_key_org",
  "wrong actor token identity":x=>x[1].auth.account_id=observerUserId,
  "wrong observer token identity":x=>x[2].auth.account_id=actorUserId,
  "shared identity":x=>x[0].observerUserId=actorUserId,
  "missing provider identity":x=>delete x[1].user,
  "observer mutation-capable":x=>x[2].readOnly=false,
  "incomplete active":x=>x[1].activeComplete=false,
  "incomplete recovery":x=>x[2].recoverableComplete=false,
  "unexpected hidden recoverable":x=>x[2].recoverable.push({id:"other"}),
  "elevated protected actor":x=>x[1].active[0].effective_project_permission="ADMIN",
  "missing protected actor project":x=>x[1].active.pop(),
  "wrong organization":x=>x[2].active[0].org_id="org-other",
  "actor extra active":x=>x[1].active.push({id:"unexpected"}),
  "missing member":x=>x[2].memberships[0].data.shift(),
  "member id not user id":x=>x[2].memberships[0].data[0].member_id=actorUserId,
  "elevated member":x=>x[2].memberships[1].data[0].project_role="admin",
  "unexpected explicit grant":x=>x[2].memberships[0].data[0].explicit_project_permission="ADMIN",
  "incomplete memberships":x=>x[2].memberships[2].complete=false,
  "duplicate memberships":x=>x[2].memberships[0].data.push(x[2].memberships[0].data[0]),
  "sparse baseline":x=>delete x[0].protectedIds[0],
};
for(const [name,mutate] of Object.entries(defects))test(name,()=>{
  const data=fixture();mutate(data);
  assert.throws(()=>assertLaunchViewerPrecreate(...data),/launch_viewer_scope_unconfirmed/);
});
