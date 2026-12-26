// Dedicated independent PostgreSQL journal. No caller-supplied Pool, URL,
// stream, TLS callback or transaction. Private credentials stay in memory.
import pg from "pg";
import {X509Certificate} from "node:crypto";
import {isIP} from "node:net";
import {checkServerIdentity,TLSSocket} from "node:tls";

const invalid=()=>{throw Error("outer_journal_preflight_failed");};
const unconfirmed=()=>{throw Error("outer_journal_unconfirmed");};
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&
  Reflect.ownKeys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const roleName=/^[a-z_][a-z0-9_]{0,62}$/;
const userName=/^[a-z_][a-z0-9_.-]{0,126}$/;
function validHost(host){
  return typeof host==="string"&&host.length<=253&&host.includes(".")&&isIP(host)===0&&
    host.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}
function caFingerprint(pem){
  if(typeof pem!=="string"||!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\s*$/.test(pem)) invalid();
  try {
    const ca=new X509Certificate(pem);
    if(!ca.ca) invalid();
    return ca.fingerprint256.replaceAll(":","").toLowerCase();
  } catch { invalid(); }
}

// PostgreSQL startup options can change session authorization/durability.
// Do not allow URL sslmode to replace the explicit CA or any external defaults.
function assertEnvironment(){
  if(process.env.RENDER!==undefined||process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0"||
      ["PGOPTIONS","PGSSLMODE","PGSSLROOTCERT","PGSSLCERT","PGSSLKEY","PGSSLNEGOTIATION",
       "PGREPLICATION","PGSERVICE","PGSERVICEFILE","PGHOSTADDR"].some(key=>process.env[key]!==undefined))
    invalid();
}
function journalSettings(trust,credentials){
  assertEnvironment();
  if(!exact(trust,["host","port","database","user","role","caSha256"])||
      !validHost(trust.host)||!Number.isInteger(trust.port)||trust.port<1||trust.port>65535||
      typeof trust.database!=="string"||!roleName.test(trust.database)||
      typeof trust.user!=="string"||!userName.test(trust.user)||
      typeof trust.role!=="string"||!roleName.test(trust.role)||
      typeof trust.caSha256!=="string"||!/^[a-f0-9]{64}$/.test(trust.caSha256)||
      !exact(credentials,["password","ca"])||typeof credentials.password!=="string"||
      !credentials.password||credentials.password.length>1024||credentials.password.includes("\0")||
      caFingerprint(credentials.ca)!==trust.caSha256) invalid();
  // Copy primitive pins; asynchronous caller changes must not change the destination.
  const pin=Object.freeze({...trust}), ca=credentials.ca;
  return {pin,config:{host:pin.host,port:pin.port,database:pin.database,user:pin.user,
    password:credentials.password,ssl:{ca,rejectUnauthorized:true,minVersion:"TLSv1.2"},
    sslnegotiation:"postgres",max:1,connectionTimeoutMillis:7000,query_timeout:10000,
    application_name:"unstandard-outer-journal"}};
}
function assertClient(client,pin){
  assertEnvironment();
  const p=client?.connectionParameters,s=p?.ssl, socket=client?.connection?.stream;
  if(!(client instanceof pg.Client)||typeof client.release!=="function"||
      typeof client.getTransactionStatus!=="function"||client.getTransactionStatus()!=="I"||
      p?.host!==pin.host||p.port!==pin.port||p.database!==pin.database||p.user!==pin.user||
      !exact(s,["ca","rejectUnauthorized","minVersion"])||s.rejectUnauthorized!==true||
      s.minVersion!=="TLSv1.2"||caFingerprint(s.ca)!==pin.caSha256||
      !(socket instanceof TLSSocket)||socket.encrypted!==true||socket.authorized!==true||
      !["TLSv1.2","TLSv1.3"].includes(socket.getProtocol())) invalid();
  // Recheck hostname against the actual peer. A TLS proxy must ALSO provide
  // evidence of a TLS-protected PostgreSQL backend below, not just front TLS.
  try {
    const cert=socket.getPeerCertificate();
    if(!cert?.raw?.length||checkServerIdentity(pin.host,cert)!==undefined) invalid();
  } catch { invalid(); }
}

// Keep these exact statements shared with the disposable PG concurrency test.
// They bypass no actual executor checks; only retireOne holds DELETE authority.
export const journalStatements=Object.freeze({
  claim:"INSERT INTO outer_guard.claims(target,manifest,gate) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
  absent:"INSERT INTO outer_guard.observations(target,manifest,proof) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
});
export const journalProofSql=[
  "SELECT pg_catalog.current_database() AS database, current_user::text AS role, session_user::text AS session_role,",
  "(pg_catalog.current_setting('server_version_num')::integer BETWEEN 170000 AND 179999) AS pg17,",
  "(pg_catalog.current_setting('search_path')='pg_catalog') AS trusted_path,",
  "(pg_catalog.current_setting('synchronous_commit')='on' AND pg_catalog.current_setting('fsync')='on') AS durable,",
  "(NOT pg_catalog.pg_is_in_recovery() AND pg_catalog.current_setting('transaction_read_only')='off') AS writable,",
  "(ssl.ssl IS TRUE AND ssl.version IN ('TLSv1.2','TLSv1.3')) AS backend_tls,",
  "(r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)) AS restricted_role,",
  "(NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)) AS no_memberships,",
  "COALESCE((SELECT pg_catalog.count(*)=2 AND pg_catalog.bool_and(",
  "c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND c.relowner=n.nspowner AND c.relowner<>r.oid",
  "AND NOT c.relispartition",
  "AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite w WHERE w.ev_class=c.oid)",
  "AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid)",
  "AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid)",
  "AND ARRAY(SELECT a.attname::text||':'||pg_catalog.format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull::text||':'||a.attidentity::text||':'||a.attgenerated::text",
  "FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum)=",
  "CASE c.relname WHEN 'claims' THEN ARRAY['target:text:true::','manifest:text:true::','gate:text:true::','claimed_at:timestamp with time zone:true::']::text[]",
  "ELSE ARRAY['target:text:true::','manifest:text:true::','proof:text:true::','observed_at:timestamp with time zone:true::']::text[] END",
  "AND (SELECT pg_catalog.count(*)=1 AND pg_catalog.bool_and(a.attname=CASE c.relname WHEN 'claims' THEN 'claimed_at' ELSE 'observed_at' END",
  "AND pg_catalog.pg_get_expr(d.adbin,d.adrelid) IN ('clock_timestamp()','pg_catalog.clock_timestamp()'))",
  "FROM pg_catalog.pg_attrdef d JOIN pg_catalog.pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE d.adrelid=c.oid)",
  "AND pg_catalog.has_schema_privilege(n.oid,'USAGE') AND NOT pg_catalog.has_schema_privilege(n.oid,'CREATE')",
  "AND pg_catalog.has_table_privilege(c.oid,'INSERT')",
  "AND NOT pg_catalog.has_table_privilege(c.oid,'INSERT WITH GRANT OPTION, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')",
  "AND NOT pg_catalog.has_any_column_privilege(c.oid,'INSERT WITH GRANT OPTION, SELECT, UPDATE, REFERENCES')",
  "AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid=c.oid AND pk.contype='p' AND pk.convalidated AND NOT pk.condeferrable",
  "AND ARRAY(SELECT a.attname::text FROM pg_catalog.unnest(pk.conkey) WITH ORDINALITY k(attnum,ord)",
  "JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.attnum ORDER BY k.ord)=",
  "CASE c.relname WHEN 'claims' THEN ARRAY['target']::text[] ELSE ARRAY['target','manifest','proof']::text[] END)",
  ") FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace",
  "WHERE n.nspname='outer_guard' AND c.relname IN ('claims','observations')),false) AS journal_acl",
  "FROM pg_catalog.pg_roles r LEFT JOIN pg_catalog.pg_stat_ssl ssl ON ssl.pid=pg_catalog.pg_backend_pid()",
  "WHERE r.rolname=current_user"
].join("\n");
const checks=["pg17","trusted_path","durable","writable","backend_tls","restricted_role","no_memberships","journal_acl"];
function assertProof(result,pin){
  const row=result?.rows?.[0];
  if(result?.command!=="SELECT"||result.rowCount!==1||result.rows.length!==1||
      row?.database!==pin.database||row.role!==pin.role||row.session_role!==pin.role||
      !checks.every(key=>row[key]===true)) invalid();
}
function assertState(client,status){
  if(client.getTransactionStatus()!==status) unconfirmed();
}

// Every mutation gets its own checked-out client and self-owned transaction.
// A transaction-pooling proxy cannot move the evidence query and INSERT to
// different backend transactions. COMMIT must be acknowledged before DELETE.
export function postgresGuard(trust,credentials){
  const {pin,config}=journalSettings(trust,credentials);
  const pool=new pg.Pool(config);
  async function transact(sql,params,accept){
    let client;
    try {
      assertEnvironment();
      client=await pool.connect();
      assertClient(client,pin);
      if((await client.query("BEGIN")).command!=="BEGIN") unconfirmed();
      assertState(client,"T");
      if((await client.query("SET LOCAL search_path TO pg_catalog")).command!=="SET") unconfirmed();
      assertState(client,"T");
      assertProof(await client.query(journalProofSql),pin);
      assertState(client,"T");
      let result=true;
      if(sql){
        const reply=await client.query(sql,params);
        if(reply.command!=="INSERT"||![0,1].includes(reply.rowCount)) unconfirmed();
        result=accept(reply.rowCount);
        assertState(client,"T");
      }
      const commit=await client.query("COMMIT");
      if(commit.command!=="COMMIT") unconfirmed();
      assertState(client,"I");
      return result;
    } catch(err) {
      // A lost commit acknowledgement never authorizes deletion; error
      // text from driver/provider can contain sensitive metadata.
      if(err?.message==="outer_journal_preflight_failed") invalid();
      unconfirmed();
    } finally {
      // Do not recycle a checked-out connection or its authorization state.
      if(client&&typeof client.release==="function") {
        try {client.release(true);} catch {unconfirmed();}
      }
    }
  }
  return Object.freeze({
    preflight:()=>transact(),
    claim:({id,manifestHash,gateHash})=>transact(journalStatements.claim,[id,manifestHash,gateHash],count=>count===1),
    markAbsent:(manifest,id,proof)=>transact(journalStatements.absent,[id,manifest,proof],()=>true),
    close:()=>pool.end(),
  });
}
