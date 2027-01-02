import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import pg from "pg";
import {databaseTarget} from "../../db/client.mts";
import {journalStatements,journalProofSql} from "./outer-journal.mjs";

// This fixture is a deliberately local owner/SQL concurrency test only.
// It uses the exact shared INSERTs, not the authenticated outer executor.
function fixtureGuard(pool){
  return {
    async claim(a){const r=await pool.query(journalStatements.claim,[a.id,a.manifestHash,a.gateHash]);return r.command==="INSERT"&&r.rowCount===1;},
    async markAbsent(manifest,id,proof){const r=await pool.query(journalStatements.absent,[id,manifest,proof]);return r.command==="INSERT"&&[0,1].includes(r.rowCount);}
  };
}

const fixture=databaseTarget(),url=new URL(fixture.value);
if(!fixture.local||!["b2c_runner","b2c_fixture"].includes(url.username)||
   process.env.B2C_DB_FIXTURES!=="disposable-loopback"||process.env.B2C_TEST_RESEND_KEY)throw Error("disposable_pg17_only");
const db="claims_"+randomBytes(8).toString("hex");
url.pathname="/unstandard_b2c";
const root=new pg.Client({connectionString:url.href});
await root.connect();
let created=false, writerCreated=false, writerClient;
const writer="claims_writer_"+randomBytes(8).toString("hex");
const fixturePassword=randomBytes(24).toString("hex");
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
  // Exercise the real proof SQL against a disposable, restricted login.
  // Plain loopback is intentionally NOT accepted as actual external TLS.
  await root.query("CREATE ROLE "+writer+" LOGIN PASSWORD '"+fixturePassword+"' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
  writerCreated=true;
  await a.query("GRANT USAGE ON SCHEMA outer_guard TO "+writer);
  await a.query("GRANT INSERT ON ALL TABLES IN SCHEMA outer_guard TO "+writer);
  const writerUrl=new URL(url.href);
  writerUrl.username=writer;writerUrl.password=fixturePassword;
  writerClient=new pg.Client({connectionString:writerUrl.href,ssl:false});
  await writerClient.connect();
  async function readProof(){
    await writerClient.query("BEGIN");
    try {
      await writerClient.query("SET LOCAL search_path TO pg_catalog");
      const {rows:[proof]}=await writerClient.query(journalProofSql);
      await writerClient.query("COMMIT");
      return proof;
    } catch(err){await writerClient.query("ROLLBACK");throw err;}
  }
  const proof=await readProof();
  assert.equal(proof.database,db);assert.equal(proof.role,writer);assert.equal(proof.session_role,writer);
  for(const key of ["pg17","trusted_path","durable","writable","restricted_role","no_memberships","journal_acl"])
    assert.equal(proof[key],true,key);
  assert.equal(proof.backend_tls,false);
  // A column-level privilege must be caught even without table-level SELECT.
  await a.query("GRANT SELECT (target) ON outer_guard.claims TO "+writer);
  assert.equal((await readProof()).journal_acl,false);
  await a.query("REVOKE SELECT (target) ON outer_guard.claims FROM "+writer);
  assert.equal((await readProof()).journal_acl,true);
  // An altered table must never masquerade as the durable claim contract.
  for(const [alter,revert] of [
    ["CREATE RULE fixture_rule AS ON INSERT TO outer_guard.claims DO INSTEAD NOTHING","DROP RULE fixture_rule ON outer_guard.claims"],
    ["CREATE TABLE outer_guard.fixture_child () INHERITS (outer_guard.claims)","DROP TABLE outer_guard.fixture_child"],
    ["ALTER TABLE outer_guard.claims ALTER COLUMN target TYPE varchar(64)","ALTER TABLE outer_guard.claims ALTER COLUMN target TYPE text"],
    ["ALTER TABLE outer_guard.claims ALTER COLUMN claimed_at SET DEFAULT now()","ALTER TABLE outer_guard.claims ALTER COLUMN claimed_at SET DEFAULT clock_timestamp()"],
  ]) {
    await a.query(alter);
    assert.equal((await readProof()).journal_acl,false);
    await a.query(revert);
    assert.equal((await readProof()).journal_acl,true);
  }
  await a.query("CREATE FUNCTION outer_guard.fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RETURN NEW; END; $fixture$");
  await a.query("CREATE TRIGGER fixture_trigger BEFORE INSERT ON outer_guard.claims FOR EACH ROW EXECUTE FUNCTION outer_guard.fixture_trigger()");
  assert.equal((await readProof()).journal_acl,false);
  await a.query("DROP TRIGGER fixture_trigger ON outer_guard.claims");
  await a.query("DROP FUNCTION outer_guard.fixture_trigger()");
  assert.equal((await readProof()).journal_acl,true);
  const guards=[fixtureGuard(a),fixtureGuard(b)];
  const action={id:"srv-"+"a".repeat(20),manifestHash:"b".repeat(64),gateHash:"c".repeat(64)};
  const results=await Promise.all(guards.map(g=>g.claim(action)));
  assert.deepEqual(results.sort(),[false,true]);
  const fresh=fixtureGuard(makePool());
  assert.equal(await fresh.claim({...action,gateHash:"d".repeat(64),manifestHash:"e".repeat(64)}),false);
  for(const g of guards)assert.equal(await g.markAbsent(action.manifestHash,action.id,"f".repeat(64)),true);
  for(const table of ["claims","observations"])
    assert.equal((await a.query("SELECT count(*) FROM outer_guard."+table)).rows[0].count,"1");
  // The new registry phase uses the actual provider rgc namespace; never
  // alias registry IDs as service IDs to work around a legacy constraint.
  const registry={...action,id:"rgc-"+"b".repeat(20)};
  assert.deepEqual((await Promise.all(guards.map(g=>g.claim(registry)))).sort(),[false,true]);
  assert.equal(await fresh.claim({...registry,gateHash:"e".repeat(64)}),false);
  for(const g of guards)assert.equal(await g.markAbsent(registry.manifestHash,registry.id,"a".repeat(64)),true);
  await assert.rejects(fresh.claim({...registry,id:"rgc-wrong"}),err=>err?.code==="23514");
  for(const table of ["claims","observations"])
    assert.equal((await a.query("SELECT count(*) FROM outer_guard."+table)).rows[0].count,"2");
} finally {
  try {if(writerClient)await writerClient.end();}
  finally {
    await Promise.all(pools.map(pool=>pool.end()));
    try {
      if(created)await root.query("DROP DATABASE "+db);
      if(writerCreated)await root.query("DROP ROLE "+writer);
    } finally {await root.end();}
  }
}
