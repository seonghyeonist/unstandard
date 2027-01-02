// Pure pre-create role check; no access token, SQL, network, or authorization.
// Input is sanitized, independently acquired provider membership metadata.
// The flags supplied by the trusted runtime are not evidence by themselves.
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ID=/^[a-z0-9-]{1,60}$/;
const match=(v,re)=>typeof v==="string"&&re.test(v);
const fail=()=>{throw Error("launch_viewer_scope_unconfirmed");};
const sameSet=(a,b)=>a.length===b.length&&new Set(a).size===a.length&&a.every(v=>b.includes(v));
// Neon lists per-project effective permission for the calling token, plus member rows
// from a separate observer. /auth and /users/me must be fetched by the same actor
// credential directly from the provider; never obtain these values from a job request.
export function assertLaunchViewerPrecreate(reservation, actor, observer) {
  const {org,protectedIds,actorUserId,actorMemberId,observerUserId}=reservation??{};
  if(!match(org,/^org-[a-z0-9-]{1,56}$/)||!Array.isArray(protectedIds)||
    protectedIds.length!==4||new Set(protectedIds).size!==4||
    !Array.from(protectedIds).every(x=>match(x,ID))||
    ![actorUserId,actorMemberId,observerUserId].every(x=>match(x,UUID))||
    new Set([actorUserId,actorMemberId,observerUserId]).size!==3)fail();
  // Require direct, personal user key, rather than an organization or project key.
  // Other auth modes may be supported after actual provider identity proof.
  if(actor?.auth?.auth_method!=="api_key_user"||
    actor?.auth?.account_id!==actorUserId||actor?.user?.id!==actorUserId||
    actor?.org!==org||actor?.activeComplete!==true||actor?.recoverableComplete!==true||
    !Array.isArray(actor.active)||!Array.isArray(actor.recoverable)||actor.recoverable.length!==0||
    !sameSet(Array.from(actor.active,p=>p?.id),protectedIds)||
    !actor.active.every(p=>p.org_id===org&&p.effective_project_permission==="VIEWER"))fail();
  // Observer is a distinct, provider-authenticated identity and dedicated read-only path.
  // 'readOnly' is runtime attestation, not a field in Neon raw API.
  if(observer?.auth?.account_id!==observerUserId||observer?.user?.id!==observerUserId||
    !["api_key_user","oauth"].includes(observer?.auth?.auth_method)||
    observer?.org!==org||observer?.readOnly!==true||
    observer?.activeComplete!==true||observer?.recoverableComplete!==true||
    !Array.isArray(observer.active)||!Array.isArray(observer.recoverable)||
    observer.recoverable.length!==0||
    !sameSet(Array.from(observer.active,p=>p?.id),protectedIds)||
    !observer.active.every(p=>p.org_id===org&&p.effective_project_permission==="ADMIN")||
    !Array.isArray(observer.memberships)||
    !sameSet(Array.from(observer.memberships,p=>p?.projectId),protectedIds))fail();
  let observerMemberId;
  for(const m of observer.memberships){
    if(m.complete!==true||!Array.isArray(m.data)||
       !Array.from(m.data,p=>p?.user_id).every(x=>match(x,UUID))||
       !Array.from(m.data,p=>p?.member_id).every(x=>match(x,UUID))||
       new Set(m.data.map(p=>p.user_id)).size!==m.data.length||
       new Set(m.data.map(p=>p.member_id)).size!==m.data.length)fail();
    const row=m.data.find(p=>p.user_id===actorUserId);
    if(!row||row.member_id!==actorMemberId||row.org_role!=="viewer"||
       row.project_role!=="viewer"||row.effective_project_permission!=="VIEWER"||
       row.grant_source!=="org_role_default"||
       row.org_default_project_permission!=="VIEWER"||
       row.explicit_project_permission!=null)fail();
    const observed=m.data.find(p=>p.user_id===observerUserId);
    if(!observed||observed.effective_project_permission!=="ADMIN"||
       observed.member_id===actorMemberId||observed.member_id===actorUserId||
       observed.member_id===observerUserId||
       (observerMemberId!==undefined&&observed.member_id!==observerMemberId))fail();
    observerMemberId=observed.member_id;
  }
  return Object.freeze({org,actorUserId,actorMemberId,observerUserId,
    protectedIds:Object.freeze([...protectedIds].sort()),mode:"metadata_only"});
}
