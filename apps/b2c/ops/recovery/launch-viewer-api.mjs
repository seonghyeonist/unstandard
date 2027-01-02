// Fixed GET-only Neon management metadata adapter. No provider write, SQL, or CLI.
// https://neon.com/api_spec/release/v2.json
// https://neon.com/docs/reference/api/key-concepts#pagination
// A read-only function is NOT a read-only provider credential. In particular,
// observer evidence must originate in a separately attested trust boundary.
import {assertLaunchViewerPrecreate} from "./launch-viewer.mjs";
import {inCreation} from "./launch-envelope.mjs";
const base="https://console.neon.tech/api/v2";
const limit="10";
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const id=/^[a-z0-9-]{1,60}$/;
const check=(v,p)=>typeof v==="string"&&p.test(v);
const fail=()=>{throw Error("neon_metadata_unconfirmed");};
const obj=x=>x&&typeof x==="object"&&!Array.isArray(x);
function validate(r){
  if(!check(r?.org,/^org-[a-z0-9-]{1,56}$/)||!Array.isArray(r.protectedIds)||
    r.protectedIds.length!==4||new Set(r.protectedIds).size!==4||
    !Array.from(r.protectedIds).every(x=>check(x,id))||
    ![r.actorUserId,r.actorMemberId,r.observerUserId].every(x=>check(x,uuid))||
    new Set([r.actorUserId,r.actorMemberId,r.observerUserId]).size!==3)fail();
}
function getReader(kind, fetcher, endpointPath){
  const actor=kind==="actor";
  const secret=actor?"UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY":"UNSTANDARD_NEON_LAUNCH_OBSERVER_TOKEN";
  const other=actor?"UNSTANDARD_NEON_LAUNCH_OBSERVER_TOKEN":"UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY";
  // Only one identity may be present in this process. No fallback to general NEON_API_KEY.
  const token=process.env[secret];
  if([other,"NEON_API_KEY","NEON_API_TOKEN","B2C_RECOVERY_NEON_API_KEY"].some(k=>process.env[k]!==undefined)||
    !token||!check(token,/^[!-~]{16,8192}$/))fail();
  return async (path,params)=>{
    if(!(actor&&endpointPath&&path===endpointPath)&&!(/^\/(?:auth|users\/me|projects|projects\/[a-z0-9-]{1,60}\/members)$/.test(path)))fail();
    const url=new URL(base+path);
    for(const [k,v] of Object.entries(params??{}))url.searchParams.set(k,v);
    try{
      const response=await fetcher(url,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},
        redirect:"error",cache:"no-store",credentials:"omit",signal:AbortSignal.timeout(15000)});
      if(response.status!==200||response.redirected===true||
        !/^application\/json(?:\s*;|$)/i.test(response.headers?.get("content-type")??""))fail();
      const result=await response.json();
      if(!obj(result))fail();
      return result;
    }catch{fail();} // No response content, headers, URLs, exception causes or tokens in errors.
  };
}
function cursorOK(v){return typeof v==="string"&&v.length>0&&v.length<=4096;}
function projectRow(p){
  if(!obj(p)||!check(p.id,id)||!check(p.org_id,/^org-[a-z0-9-]{1,56}$/))fail();
  if(p.effective_project_permission!==undefined&&!['VIEWER','EDITOR','ADMIN','NONE'].includes(p.effective_project_permission))fail();
  return {id:p.id,org_id:p.org_id,effective_project_permission:p.effective_project_permission};
}
async function projects(get,org,recoverable){
  let cursor;const seen=new Set(),rows=[];
  for(let i=0;i<20;i++){
    const page=await get("/projects",{org_id:org,recoverable:String(recoverable),limit,...(cursor===undefined?{}:{cursor})});
    if(!Array.isArray(page.projects)||page.projects.length>Number(limit)||!obj(page.pagination))fail();
    // Neon ProjectsResponse can report a partial list with HTTP 200,
    // including an empty page when every remaining project timed out.
    for(const missing of [page.unavailable_project_ids,page.unavailable]){
      if(missing!==undefined&&(!Array.isArray(missing)||missing.length!==0))fail();
    }
    // A second continuation scheme makes even an empty recoverable list ambiguous.
    if(Object.keys(page.pagination).some(key=>key!=="cursor"))fail();
    const next=page.pagination.cursor;
    // GET /projects uses .cursor, and the last empty page repeats the previous cursor.
    // A first empty page is accepted only with the documented pagination envelope.
    if(page.projects.length===0){
      if(cursor===undefined?next==="":next===cursor)return rows;
      fail();
    }
    if(!cursorOK(next))fail();
    if(seen.has(next))fail();
    for(const raw of page.projects){
      const p=projectRow(raw);
      if(p.org_id!==org||rows.some(x=>x.id===p.id))fail();
      rows.push(p);
    }
    if(rows.length>4)fail(); // no new active/recoverable project can pass precreate
    seen.add(next);cursor=next;
  }
  fail();
}
function memberRow(p){
  if(!obj(p)||!check(p.user_id,uuid)||!check(p.member_id,uuid))fail();
  const {user_id,member_id,org_role,project_role,grant_source,org_default_project_permission,
    effective_project_permission,explicit_project_permission}=p;
  if(!['admin','editor','viewer','collaborator'].includes(org_role)||
    (project_role!=null&&!['admin','editor','viewer'].includes(project_role))||
    (grant_source!=null&&!['explicit','org_role_default','org_admin_override','unassigned'].includes(grant_source))||
    ![org_default_project_permission,effective_project_permission,explicit_project_permission].every(v=>v==null||['VIEWER','EDITOR','ADMIN','NONE'].includes(v)))fail();
  return {user_id,member_id,org_role,project_role,grant_source,org_default_project_permission,
    effective_project_permission,explicit_project_permission};
}
async function members(get,projectId){
  let cursor;const seen=new Set(),rows=[];
  for(let i=0;i<20;i++){
    const page=await get("/projects/"+projectId+"/members",{limit,...(cursor===undefined?{}:{cursor})});
    if(!Array.isArray(page.project_members)||page.project_members.length>Number(limit)||
      (page.pagination!==undefined&&!obj(page.pagination)))fail();
    // Unlike projects, the member list uses CursorPagination.next (absent at end).
    for(const raw of page.project_members){
      const p=memberRow(raw);
      if(rows.some(x=>x.user_id===p.user_id||x.member_id===p.member_id))fail();
      rows.push(p);
    }
    if(page.pagination&&Object.keys(page.pagination).some(key=>key!=="next"&&key!=="prev"))fail();
    const next=page.pagination?.next;
    if(next===undefined)return rows;
    if(!cursorOK(next)||seen.has(next)||page.project_members.length===0)fail();
    seen.add(next);cursor=next;
  }
  fail();
}
async function identity(get,expected,methods){
  const auth=await get("/auth");
  if(auth.account_id!==expected||!methods.includes(auth.auth_method))fail();
  const user=await get("/users/me");
  if(user.id!==expected)fail();
  return {auth:{account_id:auth.account_id,auth_method:auth.auth_method},user:{id:user.id}};
}
async function inventory(get,r){
  const active=await projects(get,r.org,false),recoverable=await projects(get,r.org,true);
  if(active.length!==4||!active.every(x=>r.protectedIds.includes(x.id))||recoverable.length!==0)fail();
  return {org:r.org,activeComplete:true,recoverableComplete:true,active,recoverable};
}
// Private Viewer runner only. A pass is an authenticated metadata observation, not a creation authorization.
export async function readLaunchViewerActor(reservation,fetcher=globalThis.fetch){
  validate(reservation);
  return actorInventory(structuredClone(reservation),getReader("actor",fetcher));
}
async function actorInventory(r,get){
  const who=await identity(get,r.actorUserId,["api_key_user"]);
  const view=await inventory(get,r);
  if(!view.active.every(p=>p.effective_project_permission==="VIEWER"))fail();
  return {...who,...view};
}
// Run in a separately secured observer process, never with the Viewer credential
// in its environment. This returns metadata only, WITHOUT a readOnly attestation.
export async function readLaunchObserverMetadata(reservation,fetcher=globalThis.fetch){
  validate(reservation);
  const r=structuredClone(reservation);const get=getReader("observer",fetcher);
  const who=await identity(get,r.observerUserId,["api_key_user","oauth"]);
  const view=await inventory(get,r);
  if(!view.active.every(p=>p.effective_project_permission==="ADMIN"))fail();
  const memberships=[];
  for(const projectId of r.protectedIds){
    memberships.push({projectId,complete:true,data:await members(get,projectId)});
  }
  return {...who,...view,memberships};
}
// observer must be the separately authenticated, independently attested packet.
// Never synthesize readOnly=true in an adapter or from a job/request parameter.
export async function verifyLaunchViewerWithObserver(reservation,observer,fetcher=globalThis.fetch){
  validate(reservation);
  const r=structuredClone(reservation),o=structuredClone(observer);
  if(o?.readOnly!==true)fail();
  const actor=await readLaunchViewerActor(r,fetcher);
  return assertLaunchViewerPrecreate(r,actor,o);
}

// The pin describes an existing endpoint's historical creation window.
// It never supplies a new Launch reservation or authorizes a restore.
export async function verifyLaunchViewerCompute(reservation,observer,pin,fetcher=globalThis.fetch){
  try{
    const r=structuredClone(reservation),o=structuredClone(observer);
    validate(r);
    const {projectId,branchId,endpointId,start}=structuredClone(pin);
    if(!r.protectedIds.includes(projectId)||!check(branchId,/^br-[a-z0-9-]{1,60}$/)||
      !check(endpointId,/^ep-[a-z0-9-]{1,60}$/)||!Number.isSafeInteger(start)||start<=0||
      start>Date.now()||o?.readOnly!==true)fail();
    const path="/projects/"+projectId+"/endpoints";
    const get=getReader("actor",fetcher,path);
    assertLaunchViewerPrecreate(r,await actorInventory(r,get),o);
    // The endpoint list has no documented cursor. Reject envelope drift.
    const page=await get(path);
    if(Object.keys(page).length!==1||!Array.isArray(page.endpoints)||page.endpoints.length!==1)fail();
    const e=page.endpoints[0],g=e?.group,c=g?.computes;
    if(e?.project_id!==projectId||e.id!==endpointId||e.branch_id!==branchId||
      e.type!=="read_write"||!inCreation(e.created_at,start)||
      g?.size?.min!==1||g.size.max!==1||g.allow_readable_secondaries!==false||
      !Array.isArray(c)||c.length!==1||c[0]?.role!=="read_write"||
      !inCreation(c[0].created_at,start))fail();
    return Object.freeze({mode:"viewer_compute_metadata_only"});
  }catch{fail();}
}
