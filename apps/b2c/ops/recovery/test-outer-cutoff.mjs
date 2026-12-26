import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import pg from "pg";
import {databaseTarget} from "../../db/client.mts";
import {tick} from "./render-retirement.mjs";

const fixture=databaseTarget(), url=new URL(fixture.value);
if(!fixture.local||!["b2c_runner","b2c_fixture"].includes(url.username)||
    process.env.B2C_DB_FIXTURES!=="disposable-loopback"||process.env.B2C_TEST_RESEND_KEY)throw Error("disposable_pg17_only");
const groups=["planner","approver","runner","observer","mail","gateway"];
const owner="tea-abcdefghij", parent="evm-abcdefghij", lineage=randomUUID();
async function withCluster(work){
  const clients=[],roles=[],passwords=new Map();
  let created=false,migrated=false;
  const connect=async(user,database)=>{
    const target=new URL(url);target.pathname="/"+database;target.username=user;
    if(user!==url.username)target.password=passwords.get(user);
    const c=new pg.Client({connectionString:target.href});await c.connect();clients.push(c);return c;
  };
  const admin=await connect(url.username,"unstandard_b2c");
  try {
    assert.match((await admin.query("show server_version")).rows[0].server_version,/^17\./);
    await admin.query("create database unstandard_control");created=true;
    const root=await connect(url.username,"unstandard_control");
    await root.query(await readFile(new URL("control.sql",import.meta.url),"utf8"));migrated=true;
    const logins={};
    for(const group of groups){
      const name="check_outer_"+group;
      const password=randomBytes(24).toString("hex");passwords.set(name,password);
      await root.query("create role "+name+" login password '"+password+"' in role v12_"+group);
      roles.push(name);logins[group]=await connect(name,"unstandard_control");
    }
    await work(root,logins);
  }finally{
    for(const client of clients.slice(1))await client.end().catch(()=>{});
    if(created)await admin.query("drop database unstandard_control");
    for(const role of roles)await admin.query("drop role "+role);
    if(migrated)for(const group of groups)await admin.query("drop role v12_"+group);
    await admin.end();
  }
}
const reserve="select control.reserve($1,$2,'service',$3,$4,$5)";
const arm="select control.arm($1,$2,$2)";
const randomScope=()=>randomBytes(32).toString("hex");

await withCluster(async(root,{planner,approver,runner,observer,mail})=>{
  assert.equal((await root.query("select control.bound_outer_deadline() as d")).rows[0].d,null);
  // A new provider DB must bind boot policy before reserve or real role input.
  await root.query("insert into control.bootstrap_policy(singleton,outer_deadline) values(true,clock_timestamp()+interval '8 hours')");
  const outer=+(await root.query("select control.bound_outer_deadline() as d")).rows[0].d;
  assert.equal(+(await mail.query("select control.bound_outer_deadline() as d")).rows[0].d,outer);
  await assert.rejects(planner.query("select * from control.bootstrap_policy"),{code:"42501"});
  await assert.rejects(root.query("update control.bootstrap_policy set outer_deadline=outer_deadline+interval '1 hour'"),/outer deadline immutable/);
  await assert.rejects(root.query("delete from control.bootstrap_policy"),/outer deadline immutable/);
  await assert.rejects(root.query("truncate control.bootstrap_policy"),/outer deadline immutable/);
  await assert.rejects(root.query("insert into control.bootstrap_policy(singleton,outer_deadline) values(true,clock_timestamp()+interval '9 hours')"),/outer deadline not bindable/);
  const run=randomUUID(),scope=randomScope();
  await planner.query(reserve,[run,scope,owner,lineage,parent]);
  await approver.query(arm,[run,scope]);
  const row=(await observer.query("select next_try,control.effective_retirement_deadline(reserved_at) as hard_at from control.jobs where run=$1",[run])).rows[0];
  assert.equal(+row.hard_at,outer-2*3600000);
  assert.equal(+row.next_try,outer-6*3600000);
  const earlier=(await runner.query("select control.effective_retirement_deadline(now()-interval '23 hours') as d")).rows[0].d;
  assert.ok(Math.abs(+earlier-Date.now()-3600000)<5000); // own 24h limit can still win
  console.log("outer cutoff PG17 | immutable boot row, earlier first/final/absolute deadline and least privilege OK");
});

await withCluster(async(root,{planner,approver,runner,observer})=>{
  // A deliberately tiny remaining window is synthetic-only. The actual fresh
  // private control image refuses such activation; it also fails reserve/arm here.
  await root.query("insert into control.bootstrap_policy(singleton,outer_deadline) values(true,clock_timestamp()+interval '2 hours 8 seconds')");
  const outer=+(await root.query("select control.bound_outer_deadline() as d")).rows[0].d;
  const hard=outer-2*3600000;
  await assert.rejects(planner.query(reserve,[randomUUID(),randomScope(),owner,lineage,parent]),/outer cutoff too near/);
  const fresh=randomUUID(),freshScope=randomScope();
  // Privileged synthetic injection models an already reserved row at a late arm.
  await root.query("insert into control.jobs(run,scope,kind,owner_id,lineage,parent_ref) values($1,$2,'service',$3,$4,$5)",
    [fresh,freshScope,owner,lineage,parent]);
  await assert.rejects(approver.query(arm,[fresh,freshScope]),/not armable/);
  const old=randomUUID(),oldScope=randomScope();
  await root.query(`insert into control.jobs(run,scope,kind,owner_id,lineage,parent_ref,reserved_at,state,target,created_at,armed_proof,next_try)
    values($1,$2,'service',$3,$4,$5,clock_timestamp()-interval '6 hours','CREATED','srv-old',
    clock_timestamp()-interval '6 hours'+interval '1 second',$2,clock_timestamp())`,[old,oldScope,owner,lineage,parent]);
  const job=(await runner.query("select * from control.claim($1)",[old])).rows[0];
  assert.ok(job);
  assert.equal(+job.next_try,hard);
  assert.equal(+job.lease_until,hard);
  await delay(Math.max(0,hard-Date.now()+100));
  // Deadline wake must see the effective breach even if next_try is later.
  await root.query("update control.jobs set next_try=clock_timestamp()+interval '10 minutes',lease_until=null where run=$1",[old]);
  const alerts=[];
  await tick(runner,()=>{throw Error("no deletion before retry due");},a=>alerts.push(a),async()=>{});
  assert.deepEqual(alerts,["retirement_over_24h"]);
  assert.equal((await observer.query("select count(*)::int n from control.history where run=$1 and event='BREACH'",[old])).rows[0].n,1);
  const late=randomUUID(),lateScope=randomScope(),seen=randomScope();
  await root.query(`insert into control.jobs(run,scope,kind,owner_id,lineage,parent_ref,reserved_at,state,target,created_at,fence,provider_seen_at,observed)
    values($1,$2,'service',$3,$4,$5,clock_timestamp()-interval '6 hours','RETIRING','srv-late',
    clock_timestamp()-interval '6 hours'+interval '1 second',1,clock_timestamp(),$6)`,[late,lateScope,owner,lineage,parent,seen]);
  await root.query("insert into control.history(run,event,fence,proof) values($1,'OBSERVED',1,$2)",[late,seen]);
  await observer.query("select control.attest($1,$2,1,$3,$3,$3,$3)",[late,lateScope,seen]);
  assert.equal((await observer.query("select count(*)::int n from control.history where run=$1 and event='BREACH'",[late])).rows[0].n,1);
  console.log("outer cutoff PG17 | reject late reserve/arm, lease cap, hard wake and late observer breach OK");
});
