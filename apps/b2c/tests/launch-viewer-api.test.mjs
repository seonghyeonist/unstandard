import test from "node:test";
import assert from "node:assert/strict";
import {readLaunchViewerActor,readLaunchObserverMetadata,verifyLaunchViewerWithObserver} from "../ops/recovery/launch-viewer-api.mjs";
const actorKey="UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY",observerKey="UNSTANDARD_NEON_LAUNCH_OBSERVER_TOKEN";
const actorId="11111111-1111-1111-1111-111111111111",memberId="22222222-2222-2222-2222-222222222222",
  observerId="33333333-3333-3333-3333-333333333333",observerMember="44444444-4444-4444-4444-444444444444";
const reservation={org:"org-test",protectedIds:["existing-1","existing-2","existing-3","existing-4"],
  actorUserId:actorId,actorMemberId:memberId,observerUserId:observerId};
const sentinel="test_token_never_use_live_0000000000";
async function withKey(name,fn){
  const before=[process.env[actorKey],process.env[observerKey]];
  delete process.env[actorKey];delete process.env[observerKey];
  if(name)process.env[name]=sentinel;
  try{return await fn();}finally{
    for(const [i,k] of [actorKey,observerKey].entries()){
      if(before[i]===undefined)delete process.env[k];else process.env[k]=before[i];
    }
  }
}
function fake(kind,edit){
  const user=kind==="actor"?actorId:observerId,permission=kind==="actor"?"VIEWER":"ADMIN";
  const seen=[];
  const fetcher=async(url,opts)=>{
    assert.equal(url.origin,"https://console.neon.tech");
    assert.equal(opts.method,"GET");assert.equal(opts.redirect,"error");assert.equal(opts.credentials,"omit");
    assert.equal(opts.headers.Authorization,"Bearer "+sentinel);
    const path=url.pathname.replace("/api/v2",""),q=url.searchParams,cursor=q.get("cursor");
    seen.push(path);
    let body;
    if(path==="/auth")body={account_id:user,auth_method:"api_key_user",auth_data:sentinel};
    else if(path==="/users/me")body={id:user,email:"private@example.invalid",name:sentinel};
    else if(path==="/projects"){
      assert.equal(q.get("org_id"),reservation.org);
      if(q.get("recoverable")==="true")body={projects:[],pagination:{cursor:""}};
      else{
        const rows=reservation.protectedIds.map(id=>({id,org_id:reservation.org,effective_project_permission:permission,name:sentinel}));
        body=cursor===null?{projects:rows.slice(0,2),pagination:{cursor:"p1"}}:
          cursor==="p1"?{projects:rows.slice(2),pagination:{cursor:"p2"}}:{projects:[],pagination:{cursor:"p2"}};
      }
    }else if(/^\/projects\/existing-[1-4]\/members$/.test(path)){
      const viewer={user_id:actorId,member_id:memberId,org_role:"viewer",project_role:"viewer",
        grant_source:"org_role_default",org_default_project_permission:"VIEWER",effective_project_permission:"VIEWER",name:sentinel};
      const admin={user_id:observerId,member_id:observerMember,org_role:"admin",project_role:"admin",
        grant_source:"org_role_default",org_default_project_permission:"ADMIN",effective_project_permission:"ADMIN",email:sentinel};
      body=cursor===null?{project_members:[viewer],pagination:{next:"m1"}}:{project_members:[admin]};
    }else throw Error("unexpected endpoint");
    let envelope={status:200,redirected:false,headers:{get:()=>"application/json"},json:async()=>body};
    if(edit)envelope=edit(path,q,body,envelope)??envelope;
    return envelope;
  };
  return {fetcher,seen};
}
test("live adapter shape: independent probes, all pages, sanitization; attestation not synthesized",async()=>{
  const a=fake("actor"),o=fake("observer");
  const actor=await withKey(actorKey,()=>readLaunchViewerActor(reservation,a.fetcher));
  const obs=await withKey(observerKey,()=>readLaunchObserverMetadata(reservation,o.fetcher));
  assert.equal(actor.active.length,4);assert.equal(obs.memberships.length,4);
  assert.equal(obs.readOnly,undefined);assert.equal(a.seen.length,6);assert.equal(o.seen.length,14);
  assert(!JSON.stringify([actor,obs]).includes(sentinel));
  await withKey(actorKey,()=>assert.rejects(()=>verifyLaunchViewerWithObserver(reservation,obs,a.fetcher),/neon_metadata_unconfirmed/));
  // Explicit synthetic attestation from the mock boundary only.
  const pass=await withKey(actorKey,()=>verifyLaunchViewerWithObserver(reservation,{...obs,readOnly:true},a.fetcher));
  assert.equal(pass.mode,"metadata_only");
});
const defects={
  "wrong identity":(p,q,b)=>{if(p==="/auth")b.account_id=observerId;},
  "org key":(p,q,b)=>{if(p==="/auth")b.auth_method="api_key_org";},
  "wrong current user":(p,q,b)=>{if(p==="/users/me")b.id=observerId;},
  "wrong project org":(p,q,b)=>{if(p==="/projects"&&b.projects.length)b.projects[0].org_id="org-other";},
  "first empty has foreign cursor":(p,q,b)=>{if(p==="/projects"&&q.get("recoverable")==="true")b.pagination.cursor="unexpected";},
  "missing cursor":(p,q,b)=>{if(p==="/projects")delete b.pagination;},
  "repeated nonterminal cursor":(p,q,b)=>{if(p==="/projects"&&q.get("cursor")==="p1")b.pagination.cursor="p1";},
  "different terminal cursor":(p,q,b)=>{if(p==="/projects"&&q.get("cursor")==="p2")b.pagination.cursor="changed";},
  "unexpected recoverable":(p,q,b)=>{if(q.get("recoverable")==="true")b.projects=[{id:"other",org_id:reservation.org}];},
  "elevated Viewer":(p,q,b)=>{if(p==="/projects"&&b.projects.length)b.projects[0].effective_project_permission="ADMIN";},
  "HTML challenge":(p,q,b,r)=>({...r,status:403,headers:{get:()=>"text/html"}}),
  "redirect":(p,q,b,r)=>({...r,redirected:true}),
  "network error redacted":()=>{throw Error(sentinel);}
};
for(const [name,edit] of Object.entries(defects))test(name,async()=>{
  await withKey(actorKey,()=>assert.rejects(()=>readLaunchViewerActor(reservation,fake("actor",edit).fetcher),
    e=>e.message==="neon_metadata_unconfirmed"&&!String(e).includes(sentinel)));
});
test("no credential fallback or shared credential process",async()=>{
  await withKey(null,()=>assert.rejects(()=>readLaunchViewerActor(reservation,fake("actor").fetcher),/neon_metadata_unconfirmed/));
  await withKey(actorKey,async()=>{
    process.env[observerKey]=sentinel;
    await assert.rejects(()=>readLaunchViewerActor(reservation,fake("actor").fetcher),/neon_metadata_unconfirmed/);
  });
});
test("member pagination uses next, refuses invalid cursor and unknown response envelope",async()=>{
  for(const edit of [
    (p,q,b)=>{if(p.endsWith("/members")){b.pagination={next:"m1"};}},
    (p,q,b)=>{if(p.endsWith("/members")){b.data=b.project_members;delete b.project_members;}},
    (p,q,b)=>{if(p.endsWith("/members")&&q.get("cursor")==="m1"){b.project_members[0].user_id=actorId;}},
  ])await withKey(observerKey,()=>assert.rejects(()=>readLaunchObserverMetadata(reservation,fake("observer",edit).fetcher),/neon_metadata_unconfirmed/));
});
test("unsafe path input rejected before calling provider",async()=>{
  await withKey(actorKey,async()=>{
    const {seen,fetcher}=fake("actor");
    await assert.rejects(()=>readLaunchViewerActor({...reservation,protectedIds:["../auth",...reservation.protectedIds.slice(1)]},fetcher),/neon_metadata_unconfirmed/);
    assert.equal(seen.length,0);
  });
});
