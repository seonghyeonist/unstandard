import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import pg from "pg";
import {databaseTarget} from "../../db/client.mts";
import {postgresGuard} from "./outer-executor.mjs";

const fixture=databaseTarget(),url=new URL(fixture.value);
if(!fixture.local||!["b2c_runner","b2c_fixture"].includes(url.username)||
   process.env.B2C_DB_FIXTURES!=="disposable-loopback"||process.env.B2C_TEST_RESEND_KEY)throw Error("disposable_pg17_only");
const db="claims_"+randomBytes(8).toString("hex");
url.pathname="/unstandard_b2c";
const root=new pg.Client({connectionString:url.href});
await root.connect();
let created=false;
const pools=[];
try {
  assert.match((await root.query("show server_version")).rows[0].server_version,/^17\./);
  await root.query("CREATE DATABASE "+db);
  created=true;
  url.pathname="/"+db;
  const makePool=()=>{
    const pool=new pg.Pool({connectionString:url.href,max:1});
    pools.push(pool);
    return pool;
  };
  const a=makePool(),b=makePool();
  await a.query(await readFile(new URL("outer-claims.sql",import.meta.url),"utf8"));
  const guards=[postgresGuard(a),postgresGuard(b)];
  const action={id:"srv-"+"a".repeat(20),manifestHash:"b".repeat(64),gateHash:"c".repeat(64)};
  const results=await Promise.all(guards.map(g=>g.claim(action)));
  assert.deepEqual(results.sort(),[false,true]);
  const fresh=postgresGuard(makePool());
  assert.equal(await fresh.claim({...action,gateHash:"d".repeat(64),manifestHash:"e".repeat(64)}),false);
  for(const g of guards)assert.equal(await g.markAbsent(action.manifestHash,action.id,"f".repeat(64)),true);
  for(const table of ["claims","observations"])
    assert.equal((await a.query("SELECT count(*) FROM outer_guard."+table)).rows[0].count,"1");
} finally {
  await Promise.all(pools.map(pool=>pool.end()));
  try {if(created)await root.query("DROP DATABASE "+db);} finally {await root.end();}
}
