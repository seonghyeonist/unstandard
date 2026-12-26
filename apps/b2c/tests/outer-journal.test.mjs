import assert from "node:assert/strict";
import test from "node:test";
import {postgresGuard,journalStatements} from "../ops/recovery/outer-journal.mjs";
import {journalCredentials,journalTrust,mockJournal} from "./outer-journal-fixture.mjs";

const guardFor=()=>postgresGuard(journalTrust,journalCredentials);
const target={id:"srv-"+"a".repeat(20),manifestHash:"b".repeat(64),gateHash:"c".repeat(64)};

test("outer journal requires independent exact pins, CA, and explicit private credentials",()=>{
  for(const trust of [
    undefined,{...journalTrust,host:"127.0.0.1"},{...journalTrust,host:"https://example.com"},
    {...journalTrust,host:"localhost"},{...journalTrust,port:0},{...journalTrust,database:""},
    {...journalTrust,user:""},{...journalTrust,role:""},{...journalTrust,caSha256:"a".repeat(64)},
    {...journalTrust,sslmode:"disable"},{...journalTrust,connectionString:"postgres://wrong.example.invalid/db?sslmode=disable"},
  ]) assert.throws(()=>postgresGuard(trust,journalCredentials),/outer_journal_preflight_failed/);
  for(const credentials of [
    undefined,{...journalCredentials,password:""},{...journalCredentials,ca:"wrong"},
    {...journalCredentials,ca:journalCredentials.ca+"\n"+journalCredentials.ca},
    {...journalCredentials,ssl:{rejectUnauthorized:false}},
    {...journalCredentials,checkServerIdentity:()=>undefined},
  ])assert.throws(()=>postgresGuard(journalTrust,credentials),/outer_journal_preflight_failed/);
});

test("explicit journal transaction commits before returning claim and never uses Pool.query",async ctx=>{
  const f=mockJournal(ctx);
  const guard=guardFor();
  try {
    assert.equal(await guard.preflight(),true);
    assert.equal(await guard.claim(target),true);
    assert.equal(await guard.markAbsent(target.manifestHash,target.id,"d".repeat(64)),true);
    assert.deepEqual(f.calls.map(c=>c.sql.split("\n")[0]),[
      "BEGIN","SET LOCAL search_path TO pg_catalog","SELECT pg_catalog.current_database() AS database, current_user::text AS role, session_user::text AS session_role,","COMMIT",
      "BEGIN","SET LOCAL search_path TO pg_catalog","SELECT pg_catalog.current_database() AS database, current_user::text AS role, session_user::text AS session_role,",
      journalStatements.claim,"COMMIT",
      "BEGIN","SET LOCAL search_path TO pg_catalog","SELECT pg_catalog.current_database() AS database, current_user::text AS role, session_user::text AS session_role,",
      journalStatements.absent,"COMMIT",
    ]);
    assert.deepEqual(f.calls[7].params,[target.id,target.manifestHash,target.gateHash]);
    assert.ok(f.calls[2].sql.includes("pg_catalog.pg_stat_ssl")&&f.calls[2].sql.includes("pg_catalog.pg_constraint")&&f.calls[2].sql.includes("pg_catalog.pg_inherits"));
    assert.deepEqual(f.releases,[true,true,true]);
    assert.ok(f.options.every(o=>o.host===journalTrust.host&&o.ca===journalCredentials.ca&&
      o.rejectUnauthorized&&o.minVersion==="TLSv1.2"&&o.noConnectionString));
  } finally {await guard.close();}
});

test("a consumed claim remains false but its transaction is acknowledged",async ctx=>{
  const f=mockJournal(ctx,{rowCount:0}),guard=guardFor();
  try {
    assert.equal(await guard.claim(target),false);
    assert.equal(f.calls.at(-1).sql,"COMMIT");
    assert.deepEqual(f.releases,[true]);
  } finally {await guard.close();}
});

for(const [name,faults] of [
  ["cleartext frontend",{encrypted:false}],["untrusted peer",{authorized:false}],
  ["obsolete frontend TLS",{protocol:"TLSv1.1"}],["wrong peer name",{peer:{raw:Buffer.from("mock"),subjectaltname:"DNS:wrong.example.invalid"}}],
  ["missing peer certificate",{peer:{subjectaltname:"DNS:"+journalTrust.host}}],
  ["wrong actual connection host",{client:{host:"different.example.invalid"}}],
  ["actual SSL override",{client:{ssl:{ca:journalCredentials.ca,rejectUnauthorized:false,minVersion:"TLSv1.2"}}}],
  ["preexisting transaction",{initialState:"T"}],["aborted transaction",{initialState:"E"}],
  ["wrong backend database",{proof:{database:"other"}}],["role changed",{proof:{role:"postgres"}}],
  ["different session user",{proof:{session_role:"postgres"}}],["backend TLS unavailable",{proof:{backend_tls:false}}],
  ["synchronous durability disabled",{proof:{durable:false}}],["read-only replica",{proof:{writable:false}}],
  ["wrong PG version",{proof:{pg17:false}}],["unsafe search path",{proof:{trusted_path:false}}],["admin role",{proof:{restricted_role:false}}],
  ["role memberships",{proof:{no_memberships:false}}],["journal privileges or PK mismatch",{proof:{journal_acl:false}}],
  ["missing backend proof",{proof:{backend_tls:undefined}}]
]){
  test("outer journal refuses "+name+" before INSERT",async ctx=>{
    const f=mockJournal(ctx,faults),guard=guardFor();
    try {
      await assert.rejects(guard.claim(target),/outer_journal_preflight_failed/);
      assert.ok(!f.calls.some(c=>c.sql.startsWith("INSERT")));
      assert.deepEqual(f.releases,[true]);
    } finally {await guard.close();}
  });
}
for(const [name,faults] of [
  ["lost commit reply",{lostCommit:true}],["rollback command instead of commit",{commitCommand:"ROLLBACK"}],
  ["transaction state not idle after commit",{commitState:"T"}],["unexpected transaction state after insert",{afterInsertState:"I"}],
]){
  test("outer journal fails closed after "+name,async ctx=>{
    const f=mockJournal(ctx,faults),guard=guardFor();
    try {
      await assert.rejects(guard.claim(target),/outer_journal_unconfirmed/);
      assert.equal(f.calls.filter(c=>c.sql===journalStatements.claim).length,1);
      assert.deepEqual(f.releases,[true]);
    } finally {await guard.close();}
  });
}
