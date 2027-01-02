import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {diditSandbox} from "../server/didit.mts";

const pin={app:randomUUID(),workflow:randomUUID(),versionId:randomUUID(),version:1};
const secret="fixture-only-signature-secret-123456";
const vendor=randomUUID(),session=randomUUID(),now=Math.floor(Date.now()/1000);
const event={application_id:pin.app,environment:"sandbox",event_id:randomUUID(),session_id:session,
  status:"Approved",timestamp:now,created_at:now,webhook_type:"status.updated",vendor_data:vendor,
  workflow_id:pin.workflow,workflow_version:1};
const sign=(text:string)=>createHmac("sha256",secret).update(text).digest("hex");
test("Didit v3 binds authenticated dispatch time, app and workflow to the full payload",()=>{
  const provider=diditSandbox(pin,secret,"fixture-only-key",async()=>{throw Error();});
  const body=JSON.stringify(event,Object.keys(event).sort());
  const headers={"x-signature-v2":sign(body),"x-timestamp":String(now)};
  assert.equal(provider.verify(Buffer.from(JSON.stringify(event,null,2)),headers).session,session);
  for(const patch of [{environment:"live"},{created_at:undefined},{created_at:now+1},{created_at:1.5},{timestamp:now-301},{workflow_version:2},{application_id:randomUUID()}]){
    const payload=JSON.stringify({...event,...patch});
    assert.throws(()=>provider.verify(Buffer.from(payload),{"x-signature":sign(payload),"x-timestamp":String(patch.timestamp??now)}));
  }
  assert.throws(()=>provider.verify(Buffer.from(body),{...headers,"x-timestamp":String(now+1)}));
  assert.throws(()=>provider.verify(Buffer.from(body.replace("Approved","Declined")),headers));
  assert.throws(()=>provider.verify(Buffer.from(body),{"x-signature-simple":sign(body),"x-timestamp":String(now)}));
});

test("authoritative decision rejects underage warnings, overrides, reviews and identity drift",async()=>{
  const node=(node_id:string)=>[{node_id,status:"Approved",warnings:[]}];
  const baseline={workflow_id:pin.workflow,workflow_version_id:pin.versionId,workflow_version:1,
    session_id:session,vendor_data:vendor,environment:"sandbox",status:"Approved",blocklisted:false,activity_reviews:[],
    id_verifications:node("ocr"),liveness_checks:node("liveness"),face_matches:node("face_match")};
  for(const [i,patch] of [{},{status:"In Review"},{status:"Declined"},{status:"Kyc Expired"},
      {session_id:randomUUID()},{vendor_data:randomUUID()},{environment:"live"},{workflow_id:randomUUID()},
      {workflow_version_id:randomUUID()},{workflow_version:2},{blocklisted:true},{activity_reviews:[{}]},
      {id_verifications:[{node_id:"ocr",status:"Approved",warnings:[{risk:"UNDERAGE"}]}]},
      {id_verifications:[]},{liveness_checks:[]},{face_matches:[]}].entries()){
    const provider=diditSandbox(pin,secret,"fixture-only-key",async()=>Response.json({...baseline,...patch}));
    assert.equal(await provider.approved(session,vendor),i===0);
  }
  assert.throws(()=>diditSandbox({...pin,app:"289892e0-8f35-45d1-b1e4-5b6f646b1530"},secret,"fixture-only-key",fetch));
});
