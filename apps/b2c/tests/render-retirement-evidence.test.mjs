import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {reconcile} from "../ops/recovery/render-retirement.mjs";

const run=randomUUID();
const job={run,scope:"b".repeat(64),reserved_at:new Date(0),kind:"service",owner_id:"tea-abcdefghij",
  parent_ref:"evm-abcdefghij",target:"srv-abcdefghij",created_at:new Date(500),fence:2};
const item={id:job.target,ownerId:job.owner_id,environmentId:job.parent_ref,
  createdAt:job.created_at.toISOString(),name:"unstandard-rehearsal-"+run.replaceAll("-","")};
const wait=async()=>{};
const held=async()=>true;
test("a bound but never sighted target cannot be retired on repeated empty list/404",async()=>{
  const gone={list:async()=>[],detail:async()=>null};
  await assert.rejects(reconcile(job,gone,{held},wait),/target_never_observed/);
  await assert.rejects(reconcile({...job,target:null},gone,{held},wait),/ambiguous_inventory/);
  assert.match(await reconcile({...job,provider_seen_at:new Date()},gone,{held},wait),/^[a-f0-9]{64}$/);
});

test("late discovery requires binding, persisted sighting and a fresh lease before deletion",async()=>{
  const calls=[];
  const provider={list:async()=>[item],detail:async()=>item,remove:async()=>calls.push("delete")};
  const unbound={...job,target:null,created_at:null};
  const guard={bind:async()=>calls.push("bind"),sight:async()=>{calls.push("sight");throw Error("lost");},held};
  await assert.rejects(reconcile(unbound,provider,guard,wait),/lost/);
  assert.deepEqual(calls,["bind","sight"]);
  calls.length=0;
  await assert.rejects(reconcile(unbound,provider,{...guard,sight:async()=>calls.push("sight"),
    held:async()=>false},wait),/lost_fence/);
  assert.deepEqual(calls,["bind","sight"]);
});
