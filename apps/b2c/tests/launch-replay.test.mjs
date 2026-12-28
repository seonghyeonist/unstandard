import test from "node:test";
import assert from "node:assert/strict";
import {attestNeonRecoveryTarget} from "../server/recovery-neon.mts";
import {launchEnvelope} from "../ops/recovery/launch-envelope.mjs";

const now=Date.now();
const target={organizationId:"org-test",projectId:"synthetic",branchId:"br-leaf",parentBranchId:"br-root",
  endpointId:"ep-leaf",host:"ep-leaf.us-east-2.aws.neon.tech",port:5432,
  rehearsal:{restorePointUtc:new Date(now-90000).toISOString(),firstDeletionUtc:new Date(now-60000).toISOString()}};
function provider(edit){
  const start=Date.UTC(2026,11,25);
  const {project}=launchEnvelope({org:target.organizationId,run:"a".repeat(8)+"-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    lineage:"bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",proof:"c".repeat(64),plan:"launch",
    protectedIds:["one","two","three","four"],start,deadline:start+86400000});
  project.id=target.projectId;
  const branch={id:target.branchId,project_id:project.id,parent_id:target.parentBranchId,
    parent_timestamp:target.rehearsal.restorePointUtc,default:false,protected:false,current_state:"ready",
    created_at:new Date(now-30000).toISOString(),expires_at:new Date(now+3600000).toISOString()};
  const endpoint={id:target.endpointId,host:target.host,project_id:project.id,branch_id:branch.id,
    type:"read_write",disabled:false,...project.default_endpoint_settings,
    group:{size:{min:1,max:1},allow_readable_secondaries:false,computes:[{role:"read_write"}]}};
  const list={endpoints:[structuredClone(endpoint),{...structuredClone(endpoint),id:"ep-root",branch_id:branch.parent_id,
    host:"ep-root.us-east-2.aws.neon.tech"}]};
  edit?.({project,endpoint,list});
  return async(url,options)=>{
    assert.equal(options.method,"GET");
    const path="/api/v2/projects/"+project.id;
    const values={[path]:{project},[path+"/branches/br-leaf"]:{branch},[path+"/endpoints/ep-leaf"]:{endpoint},
      [path+"/endpoints"]:list};
    return Response.json(values[new URL(url).pathname]);
  };
}
const check=edit=>attestNeonRecoveryTarget(target,"fixture-private-token",provider(edit),true);
test("rehearsal rechecks Launch quota and capacity at the actual replay metadata gate",async()=>{
  await check();
  for(const edit of [
    x=>delete x.project.settings.quota,
    x=>x.project.settings.quota.compute_time_seconds=0,
    x=>x.project.settings.quota.logical_size_bytes++,
    x=>x.project.default_endpoint_settings.autoscaling_limit_max_cu=2,
    x=>x.endpoint.autoscaling_limit_max_cu=1,
    x=>x.list.endpoints[1].autoscaling_limit_max_cu=1,
    x=>x.list.endpoints[1].group.computes.push({role:"read_only"}),
    x=>x.list.endpoints[0].id="ep-swapped",
    x=>x.list.endpoints[1].branch_id="br-other",
    x=>x.list.endpoints.push(x.list.endpoints[0]),
    x=>x.list.pagination={next:"more"},
  ])await assert.rejects(check(edit),/recovery_neon_capacity_unconfirmed/);
});

test("rehearsal rejects a partial HTTP success before trusting the project",async()=>{
  const fetcher=provider();
  await assert.rejects(attestNeonRecoveryTarget(target,"fixture-private-token",async(url,opts)=>{
    const response=await fetcher(url,opts);
    return new Response(response.body,{status:206,headers:response.headers});
  },true),/neon_recovery_metadata_unavailable/);
});
