// Synthetic contract only. Never import into the live router. These are flat,
// normalized, signed test assertions, NOT Didit wire payloads or credentials.
// A real adapter must verify X-Signature-V2 and fetch the authoritative
// decision/version, then atomically consume the binding in persistent storage.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";

const workflow="0e25d771-7f92-4540-8a53-f30e7e08fa0b";
const key=randomBytes(32);
const sign=body=>createHmac("sha256",key).update(body).digest();
const actors={
  buyer:{subject:"a",session:"s1",scope:"purchase"},
  partner:{subject:"b",session:"s2",scope:"claim"}
};
function fixture(cents=0){
  const pending=new Map(),seen=new Set();
  return {
    reserve(role){
      if(!Object.hasOwn(actors,role)||!Number.isSafeInteger(cents)||cents<30||pending.has(role))return false;
      cents-=30;
      pending.set(role,{...actors[role],role,room:"r",workflow,version:1,mode:"sandbox"});
      return true;
    },
    consume(role,body,signature,now=100){
      if(!pending.has(role)||!Number.isSafeInteger(now)||now<100||now>=400||
         typeof body!=="string"||body.length>2048||!Buffer.isBuffer(signature)||
         signature.length!==32||!timingSafeEqual(sign(body),signature))return false;
      let event;
      try{event=JSON.parse(body);}catch{return false;}
      if(!event||typeof event.eventId!=="string"||!/^e[0-9]+$/.test(event.eventId)||
         seen.has(event.eventId)||!Number.isSafeInteger(event.at)||event.at<100||event.at>now||
         now-event.at>60)return false;
      const binding=pending.get(role);
      if(Object.keys(binding).some(k=>binding[k]!==event[k]))return false;
      seen.add(event.eventId);
      pending.delete(role); // any bound result consumes this attempt, including review
      return body===JSON.stringify({...binding,eventId:event.eventId,at:event.at,status:"Approved",adult:true});
    }
  };
}
function assertion(role,patch={}){
  const body=JSON.stringify({...actors[role],role,room:"r",workflow,version:1,mode:"sandbox",
    eventId:"e1",at:100,status:"Approved",adult:true,...patch});
  return [body,sign(body)];
}
test("age fixture: no budget by default, no implicit retry or shared actor",()=>{
  for(const amount of [undefined,29,-1,NaN,Infinity,30.1])assert.equal(fixture(amount).reserve("buyer"),false);
  const f=fixture(30);
  assert.ok(f.reserve("buyer"));
  assert.equal(f.reserve("partner"),false);
  assert.equal(f.consume("buyer",...assertion("buyer",{status:"In Review"})),false);
  assert.equal(f.consume("buyer",...assertion("buyer",{eventId:"e2"})),false);
  assert.equal(f.reserve("buyer"),false);
});
test("age fixture: buyer and partner require distinct sessions and one-time events",()=>{
  const f=fixture(60);
  assert.ok(f.reserve("buyer")&&f.reserve("partner"));
  assert.equal(f.consume("partner",...assertion("buyer")),false);
  assert.ok(f.consume("buyer",...assertion("buyer")));
  assert.equal(f.consume("buyer",...assertion("buyer")),false);
  assert.equal(f.consume("partner",...assertion("partner")),false);
  assert.ok(f.consume("partner",...assertion("partner",{eventId:"e2"})));
});
test("age fixture: reject stale, misbound, nonfinal, underage and extra fields",()=>{
  for(const role of Object.keys(actors)){
    for(const patch of [{status:"Declined"},{status:"In Review"},{status:"Expired"},{status:"approved"},
      {adult:false},{adult:null},{workflow:"other"},{version:2},{mode:"live"},{scope:"other"},
      {session:"unknown"},{room:"other"},{subject:"unknown"},{at:101},{at:99},{dob:"unexpected"}]){
      const f=fixture(30);
      assert.ok(f.reserve(role));
      assert.equal(f.consume(role,...assertion(role,patch)),false);
    }
  }
});
test("age fixture: signature and freshness precede consumption",()=>{
  const f=fixture(30);
  assert.ok(f.reserve("partner"));
  const [body,sig]=assertion("partner");
  for(const bad of [Buffer.alloc(0),Buffer.alloc(32),undefined])assert.equal(f.consume("partner",body,bad),false);
  assert.equal(f.consume("partner",body+" ",sig),false);
  assert.equal(f.consume("partner",body,sig,161),false);
  assert.equal(f.consume("partner",...assertion("partner",{at:400}),400),false);
});
