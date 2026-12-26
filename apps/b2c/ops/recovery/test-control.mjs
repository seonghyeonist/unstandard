import assert from "node:assert/strict";
import {generateKeyPairSync,randomBytes,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import pg from "pg";
import {controlRoleAllowed} from "../../scripts/control-client.mts";
import {databaseTarget} from "../../db/client.mts";
import {authorize} from "./pg-authority.mjs";
import {gateway as makeGateway} from "./gateway.mjs";
import {tick} from "./render-retirement.mjs";

const fixture = databaseTarget();
const url = new URL(fixture.value);
if (!fixture.local || !["b2c_runner","b2c_fixture"].includes(url.username) || process.env.B2C_DB_FIXTURES !== "disposable-loopback" ||
    process.env.B2C_TEST_RESEND_KEY) throw Error("disposable_pg17_only");
const clients = [];
const madeRoles = [];
const passwords = new Map();
function fixtureUrl(user,database) {
  const endpoint = new URL(url);
  endpoint.pathname = "/" + database;
  endpoint.username = user;
  if (user!==url.username) endpoint.password=passwords.get(user);
  return endpoint.href;
}
async function connect(user, database="unstandard_control") {
  const c = new pg.Client({connectionString:fixtureUrl(user,database)});
  await c.connect();
  clients.push(c);
  return c;
}
const admin = await connect(url.username,"unstandard_b2c");
const groups = ["planner","approver","runner","observer","gateway","mail"];
const scope = randomBytes(32).toString("hex"), run = randomUUID(), lineage = randomUUID();
const owner = "tea-abcdefghij", parent = "evm-abcdefghij", id = "srv-abcdefghij";
let created = false, migrated = false;
const log = msg => console.log("control PG17 | "+msg);
try {
  assert.match((await admin.query("show server_version")).rows[0].server_version,/^17\./);
  await admin.query("create database unstandard_control");
  created = true;
  const root = await connect(url.username);
  await root.query(await readFile(new URL("control.sql",import.meta.url),"utf8"));
  migrated = true;
  const roles = {};
  for (const group of groups) {
    const password=randomBytes(24).toString("hex");
    passwords.set("check_"+group,password);
    await root.query("create role check_"+group+" login password '"+password+"' in role v12_"+group);
    madeRoles.push(group);
    roles[group] = await connect("check_"+group);
  }
  const {planner,approver,runner,observer,gateway,mail} = roles;
  const add = (r,s) => planner.query("select control.reserve($1,$2,'service',$3,$4,$5)",[r,s,owner,lineage,parent]);
  const unarmed = randomUUID();
  await planner.query("select control.reserve($1,$2,'neon','org-fixture',$3,'member-test')",[unarmed,"d".repeat(64),lineage]);
  await assert.rejects(approver.query("select control.arm($1,$2,$2)",[unarmed,"d".repeat(64)]),/not armable/);
  const results = await Promise.allSettled([add(run,scope),add(run,scope)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  await assert.rejects(add(randomUUID(),scope),{code:"23505"});
  const arm = "select control.arm($1,$2,$2)";
  await assert.rejects(planner.query(arm,[run,scope]),{code:"42501"});
  await approver.query(arm,[run,scope]);
  await assert.rejects(approver.query(arm,[run,scope]));
  const bind = "select control.bind_target($1,$2,$3,$4,clock_timestamp(),0)";
  await assert.rejects(planner.query(bind,[run,scope,randomUUID(),id]));
  await planner.query(bind,[run,scope,lineage,id]);
  await assert.rejects(planner.query(bind,[run,scope,lineage,id]));
  await assert.rejects(mail.query("select * from control.jobs"),{code:"42501"});
  await assert.rejects(runner.query("delete from control.history"),{code:"42501"});
  await assert.rejects(observer.query("update control.jobs set state='VERIFIED'"),{code:"42501"});
  log("unique reservation, lineage and role boundaries OK");
  const claim = "select control.take_mail($1,$2) as won";
  assert.equal((await mail.query(claim,[run,"0".repeat(64)])).rows[0].won,false);
  // A commits then disappears before acknowledging delivery. B starts with a clean environment.
  passwords.set("check_a",randomBytes(24).toString("hex"));
  await root.query("create role check_a login password '"+passwords.get("check_a")+"' in role v12_mail");
  madeRoles.push("a");
  const child = spawn(process.execPath,["--input-type=module","-e",`
    import pg from "pg";
    import {mailClaim} from "./scripts/control-client.mts";
    const c = new pg.Client({connectionString:process.env.FIXTURE});
    await c.connect();
    await mailClaim(process.env.RUN,process.env.SCOPE,async()=>c)();
    if (!process.env.DUMMY) throw Error();
    process.stdout.write("reserved");
    setInterval(()=>{},1000);
  `],{env:{FIXTURE:fixtureUrl("check_a","unstandard_control"),
      RUN:run,SCOPE:scope,DUMMY:randomUUID()},stdio:["ignore","pipe","inherit"],timeout:15000});
  const exit = once(child,"exit");
  const ack = await Promise.race([once(child.stdout,"data"),exit]);
  child.kill("SIGKILL");
  assert.equal((await exit)[1],"SIGKILL");
  assert.equal(ack[0].toString(),"reserved");
  await root.query("alter role check_a nologin password null");
  await assert.rejects(connect("check_a"),e=>["28000","28P01"].includes(e.code));
  assert.equal((await root.query("select 1 from pg_stat_activity where usename='check_a'")).rowCount,0);
  execFileSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import pg from "pg";
    import {mailClaim} from "./scripts/control-client.mts";
    assert.equal(process.env.DUMMY,undefined);
    const c = new pg.Client({connectionString:process.env.FIXTURE});
    await c.connect();
    assert.equal((await c.query("select control.take_mail($1,$2) as won",[process.env.RUN,process.env.SCOPE])).rows[0].won,false);
    await assert.rejects(mailClaim(process.env.RUN,process.env.SCOPE,async()=>c)(),/consumed_or_unconfirmed/);
  `],{env:{FIXTURE:fixtureUrl("check_mail","unstandard_control"),RUN:run,SCOPE:scope},timeout:15000});
  assert.equal((await root.query("select count(*)::int n from control.attempts")).rows[0].n,1);
  const r2=randomUUID(),s2="a".repeat(64);
  await add(r2,s2);
  await approver.query(arm,[r2,s2]);
  await planner.query(bind,[r2,s2,lineage,"srv-bbbbbbbbbb"]);
  const m2 = await connect("check_mail");
  await planner.query("begin isolation level repeatable read");
  await planner.query("select state from control.jobs where run=$1",[r2]);
  const wins = await Promise.all([mail,m2].map(c=>c.query(claim,[r2,s2])));
  assert.equal(wins.filter(x=>x.rows[0].won).length,1);
  await assert.rejects(planner.query("select control.request_retirement($1,$2)",[r2,s2]),{code:"40001"});
  await planner.query("rollback");
  log("SIGKILL after commit, clean process denial, concurrent mail 1/2 OK");
  const take = c => c.query("select * from control.claim($1)",[run]);
  assert.equal((await take(runner)).rowCount,0);
  const age = minutes => root.query(`update control.jobs set reserved_at=now()-$2*interval '1 min',
    created_at=now()-$2*interval '1 min'+interval '1 second',next_try=now(),lease_until=null where run=$1`,[run,minutes]);
  await age(1200);
  const second = await connect("check_runner");
  const jobs = (await Promise.all([take(runner),take(second)])).flatMap(x=>x.rows);
  assert.equal(jobs.length,1);
  assert.ok(Math.abs(jobs[0].next_try.getTime()-Date.now()-900000)<5000);
  await age(1408);
  const final = (await take(second)).rows[0];
  assert.equal(+final.next_try-Number(final.reserved_at),1410*60000);
  await assert.rejects(runner.query("select control.finish_round($1,1,$2)",[run,scope]),/stale lease/);
  await age(1410);
  const alerts = [];
  await tick(runner,()=>{throw Error("503");},x=>alerts.push(x));
  assert.deepEqual(alerts,["retirement_retry"]);
  await age(1441);
  const signals = [];
  let deleted=false;
  await tick(second,job=>{
    const item={id,name:"unstandard-rehearsal-"+run.replaceAll("-",""),ownerId:owner,
      environmentId:parent,createdAt:job.created_at.toISOString()};
    return {list:async()=>deleted?[]:[item],detail:async()=>deleted?null:item,
      remove:async()=>{deleted=true;throw Error("lost");}};
  },x=>signals.push(x),async()=>{});
  assert.ok(deleted);
  assert.deepEqual(signals,["retirement_over_24h"]);
  const {rows:[j]} = await observer.query("select * from control.jobs where run=$1",[run]);
  assert.equal(j.state,"RETIRING");
  assert.ok(j.observed);
  const attest = "select control.attest($1,$2,$3,$4,$5,$6,$7)";
  const params = [run,scope,j.fence,j.observed,"1".repeat(64),"2".repeat(64),"3".repeat(64)];
  await assert.rejects(runner.query(attest,params),{code:"42501"});
  await assert.rejects(observer.query(attest,[...params.slice(0,6),null]));
  await observer.query(attest,params);
  await assert.rejects(observer.query(attest,params));
  assert.equal((await take(runner)).rowCount,0);
  log("lease race, stale fence, deadline retries, independent closure OK");
  // Ending a rehearsal should not leave paid resources waiting 20 hours.
  // A close during the creation window must still leave time to reconcile
  // a late or lost create response, and immediately refuse any new mail.
  const early=randomUUID(),earlyScope="e".repeat(64),earlyId="srv-cccccccccc";
  await add(early,earlyScope);
  await assert.rejects(planner.query("select control.request_retirement($1,$2)",[early,earlyScope]),/not eligible/);
  await approver.query(arm,[early,earlyScope]);
  await planner.query(bind,[early,earlyScope,lineage,earlyId]);
  const close="select control.request_retirement($1,$2)";
  await assert.rejects(observer.query(close,[early,earlyScope]),{code:"42501"});
  await assert.rejects(planner.query(close,[early,scope]),/not eligible/);
  await planner.query(close,[early,earlyScope]);
  await planner.query(close,[early,earlyScope]);
  const earlyRow=(await observer.query("select * from control.jobs where run=$1",[early])).rows[0];
  assert.ok(earlyRow.retirement_requested_at);
  assert.equal(+earlyRow.next_try-+earlyRow.reserved_at,301000);
  assert.equal((await observer.query("select count(*)::int n from control.history where run=$1 and event='RETIREMENT_REQUESTED'",[early])).rows[0].n,1);
  assert.equal((await mail.query(claim,[early,earlyScope])).rows[0].won,false);
  assert.equal((await runner.query("select * from control.claim($1)",[early])).rowCount,0);
  await root.query("update control.jobs set reserved_at=now()-interval '6 minutes',created_at=now()-interval '5 minutes 59 seconds',next_try=now() where run=$1",[early]);
  let removed=false;
  await tick(runner,j=>{
    assert.equal(j.run,early);
    const row={id:earlyId,name:"unstandard-rehearsal-"+early.replaceAll("-",""),ownerId:owner,
      environmentId:parent,createdAt:j.created_at.toISOString()};
    return {list:async()=>removed?[]:[row],detail:async()=>removed?null:row,remove:async()=>{removed=true;}};
  },()=>{throw Error("unexpected early-retirement alert");},async()=>{});
  assert.ok(removed);
  const retired=(await observer.query("select * from control.jobs where run=$1",[early])).rows[0];
  assert.ok(retired.provider_seen_at);
  // Delayed observer arrives after deadline but before the next scheduler tick.
  await root.query("update control.jobs set reserved_at=now()-interval '25 hours' where run=$1",[early]);
  await observer.query(attest,[early,earlyScope,retired.fence,retired.observed,"1".repeat(64),"2".repeat(64),"3".repeat(64)]);
  assert.equal((await observer.query("select state from control.jobs where run=$1",[early])).rows[0].state,"VERIFIED");
  assert.equal((await observer.query("select 1 from control.history where run=$1 and event='BREACH'",[early])).rowCount,1);
  await planner.query(close,[r2,s2]);
  const drain=await root.query(`select j.next_try>=a.claimed_at+interval '10 minutes' as protected
    from control.jobs j join control.attempts a using(run) where j.run=$1`,[r2]);
  assert.equal(drain.rows[0].protected,true);
  // This planner did not see the POST reply until after requesting close.
  const late=randomUUID(),lateScope="c".repeat(64),lateId="srv-zzzzzzzzzz";
  await add(late,lateScope);
  await approver.query(arm,[late,lateScope]);
  await planner.query(close,[late,lateScope]);
  await planner.query(bind,[late,lateScope,lineage,lateId]);
  assert.equal((await mail.query(claim,[late,lateScope])).rows[0].won,false);
  await root.query("update control.jobs set reserved_at=now()-interval '1199 minutes',next_try=now() where run=$1",[late]);
  const preDeadline=(await runner.query("select * from control.claim($1)",[late])).rows[0];
  assert.equal(+preDeadline.next_try-+preDeadline.reserved_at,1200*60000);
  assert.equal(+preDeadline.lease_until,+preDeadline.next_try);
  await assert.rejects(runner.query("select control.finish_round($1,$2,$3)",[late,preDeadline.fence,lateScope]),/stale lease/);
  await assert.rejects(planner.query("select control.sight($1,$2,$3)",[late,preDeadline.fence,lateId]),{code:"42501"});
  await assert.rejects(runner.query("select control.sight($1,$2,$3)",[late,preDeadline.fence,earlyId]),/stale sighting/);
  log("in-flight grace, delayed attestation, late binding, missing sighting and 20h fallback OK");
  log("early close waits for create window, blocks mail, independent retirement OK");


  const keys = generateKeyPairSync("ed25519");
  const [m,o,v,a] = Array.from({length:4},()=>randomBytes(32).toString("hex"));
  const env={RECOVERY_LINEAGE:lineage,RECOVERY_OPERATOR_TOKEN:o,RECOVERY_MAINTENANCE_TOKEN:m,
    RECOVERY_VERIFIER_TOKEN:v,RECOVERY_ADMISSION_TOKEN:a};
  const post = (token,path,body,publicKey=keys.publicKey) => authorize(gateway,env,new Request("https://fixture.invalid/"+path,
    {method:body?"POST":"GET",headers:{authorization:"Bearer "+token},body:body&&JSON.stringify({lineage,...body})}),
    keys.privateKey,publicKey);
  const writer = {operationId:randomUUID(),generation:0};
  assert.equal((await post(m,"acquire",writer)).status,200);
  const tags = Array.from({length:104},(_,i)=>String(i).padStart(43,"0"));
  const receipt = await (await post(m,"publish",{...writer,records:104,encryptedLedger:"x".repeat(42),
      recordTags:tags,sha256:scope})).json();
  assert.equal(receipt.generation,1);
  assert.equal((await gateway.query("select count(*)::int n from control.deletions")).rows[0].n,104);
  await assert.rejects(gateway.query("delete from control.journal"),{code:"42501"});
  await assert.rejects(gateway.query("update control.deletions set generation=2"),{code:"42501"});
  assert.equal((await post(m,"release",writer)).status,200);
  await assert.rejects(post(a,"write-admission",null,generateKeyPairSync("ed25519").publicKey),/bad_signed_receipt/);
  assert.equal((await post(a,"write-admission")).status,200);
  const lock={operationId:randomUUID(),...receipt,sha256:scope};
  assert.equal((await post(o,"acquire",lock)).status,200);
  assert.equal((await post(a,"write-admission")).status,409);
  let phase="locked";
  for(const next of ["restoring","replaying","verifying","verified"]) {
    const body={...lock,expectedPhase:phase,phase:next};
    if(next==="verified") assert.equal((await post(o,"transition",body)).status,403);
    assert.equal((await post(next==="verified"?v:o,"transition",body)).status,200);
    phase=next;
  }
  assert.equal((await post(v,"release",{...lock,disposition:"verified"})).status,200);
  assert.equal((await post(o,"acquire",lock)).status,409);
  assert.equal((await post(a,"write-admission")).status,200);
  const origin="https://unstandard-rehearsal-fixture.onrender.com";
  const server=makeGateway({...env,CONTROL_ORIGIN:origin,
    CONTROL_SIGNING_KEY:keys.privateKey.export({type:"pkcs8",format:"pem"}),
    CONTROL_VERIFY_KEY:keys.publicKey.export({type:"spki",format:"pem"})},
    ()=>connect("check_gateway"));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const endpoint="http://127.0.0.1:"+server.address().port+"/write-admission";
    const headers={authorization:"Bearer "+a,"x-forwarded-proto":"https"};
    // Node fetch replaces Host, so use the native HTTP request to model the reverse proxy.
    const {request}=await import("node:http");
    function probe(host,token=a) {
      return new Promise((resolve,reject)=>{
        request(endpoint,{headers:{...headers,host,authorization:"Bearer "+token}},response=>{
          response.resume();
          resolve(response.statusCode);
        }).on("error",reject).end();
      });
    }
    assert.equal(await probe("wrong.invalid"),403);
    assert.equal(await probe(new URL(origin).host,o),401);
    assert.equal(await probe(new URL(origin).host),200);
  } finally {server.close();}
  await root.query("revoke temporary on database unstandard_control from public");
  await mail.query("set search_path = pg_catalog");
  const allowed=()=>controlRoleAllowed(mail,"v12_mail");
  assert.equal(await allowed(),true);
  assert.equal(await controlRoleAllowed(mail,"v12_approver"),false);
  for(const grant of ["execute on function control.arm","select(scope) on control.jobs"]) {
    await root.query("grant "+grant+" to check_mail");
    assert.equal(await allowed(),false);
    await root.query("revoke "+grant+" from check_mail");
    assert.equal(await allowed(),true);
  }
  await root.query("grant execute on function control.arm to public");
  assert.equal(await allowed(),false);
  await root.query("revoke execute on function control.arm from public");
  assert.equal(await allowed(),true);
  log("mail rejects direct arm, public arm and column grants, accepts withdrawal OK");
  log("104 synthetic tags, signed checkpoint, verifier-only release, replay denial OK");
} finally {
  for(const c of clients.slice(1)) await c.end().catch(()=>{});
  if(created) await admin.query("drop database unstandard_control");
  for(const group of madeRoles) await admin.query("drop role check_"+group);
  if(migrated) for(const group of groups) await admin.query("drop role v12_"+group);
  await admin.end();
}
