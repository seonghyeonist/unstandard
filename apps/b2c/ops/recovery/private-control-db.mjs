// Synthetic control ledger ONLY. No provider calls, external sockets or credentials at bootstrap.
import {createPrivateKey,X509Certificate} from "node:crypto";
import {closeSync,existsSync,fsyncSync,lstatSync,openSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {createServer} from "node:net";
import {join} from "node:path";

const workspace="tea-dcm80n61egvs73dgg64g";
const environment="evm-dcn0ubcipgvc73au2rn0";
const mount="/var/lib/postgresql/data";
const data="control-pg17";
const intent=".unstandard-control-intent";
const ready=".unstandard-control-ready";
const revisionFile="/app/private-control-db/revision";
const tlsDir="/run/control-db/tls";
const hex=/^[a-f0-9]{64}$/;
// Deliberately report only fixed failure categories, never runtime variable
// names/values, filesystem paths, credential contents or provider exceptions.
const failureCategories=new Set(["runtime_provider","runtime_type","runtime_service_name","runtime_service_id",
  "runtime_public_url","runtime_git_commit","runtime_pull_preview","confirmation","workspace_environment","run_or_revision",
  "revision_mismatch","deadline","forbidden_credential","bootstrap_activation_fields","activation_identity",
  "bootstrap_secret_mount","command_shape","other"]);
class GuardRejection extends Error {
  constructor(category){super("private_control_db_unconfirmed");this.category=failureCategories.has(category)?category:"other";}
}
function requireOk(ok,category="other") { if(!ok) throw new GuardRejection(category); }
export function safeFailureCategory(error) {
  return error instanceof GuardRejection && failureCategories.has(error.category)?error.category:"other";
}

export function config(env,revision,now=Date.now()) {
  const phase=env.CONTROL_DB_PHASE, run=env.CONTROL_DB_RUN;
  const service=env.RENDER_SERVICE_ID;
  const expires=Date.parse(env.CONTROL_DB_DEADLINE??"");
  const serviceName="unstandard-control-db-"+run;
  requireOk(env.RENDER==="true","runtime_provider");
  requireOk(env.RENDER_SERVICE_TYPE==="pserv","runtime_type");
  requireOk(env.RENDER_SERVICE_NAME===serviceName,"runtime_service_name");
  requireOk(/^srv-[a-z0-9]+$/.test(service??""),"runtime_service_id");
  requireOk(!env.RENDER_EXTERNAL_URL && !env.RENDER_EXTERNAL_HOSTNAME,"runtime_public_url");
  requireOk(!env.RENDER_GIT_COMMIT,"runtime_git_commit");
  requireOk(env.IS_PULL_REQUEST!=="true","runtime_pull_preview");
  requireOk(env.CONTROL_DB_CONFIRM==="synthetic-control-db-v1","confirmation");
  requireOk(env.CONTROL_DB_WORKSPACE===workspace && env.CONTROL_DB_ENVIRONMENT===environment,"workspace_environment");
  requireOk(/^[a-f0-9]{8,32}$/.test(run??"") && /^[a-f0-9]{40}$/.test(revision),"run_or_revision");
  requireOk(env.CONTROL_DB_REVISION===revision,"revision_mismatch");
  requireOk(Number.isFinite(expires) && new Date(expires).toISOString()===env.CONTROL_DB_DEADLINE &&
    expires>now && expires-now<=86400000,"deadline");
  requireOk(!Object.keys(env).some(k=>/^(B2C_|NEON_|RESEND_|POLAR_|SYNTHETIC_RENDER_|RENDER_API_|POSTGRES_|PGPASSWORD$|PGHOST$|PGSERVICE$|PGOPTIONS$|PGUSER$|CONTROL_SIGNING_KEY$)/.test(k)),"forbidden_credential");
  if(phase==="bootstrap") {
    requireOk(!env.CONTROL_DB_EXPECT_SERVICE_ID && !env.CONTROL_DB_HOST && !env.CONTROL_DB_CA_SHA256,"bootstrap_activation_fields");
    return {phase,expires,service,serviceName,run,revision};
  }
  const host=env.CONTROL_DB_HOST, caDigest=env.CONTROL_DB_CA_SHA256;
  requireOk(phase==="activate" && service===env.CONTROL_DB_EXPECT_SERVICE_ID &&
    typeof host==="string" && host.length<=63 && host.startsWith(serviceName+"-") &&
    /^[a-z0-9]{4,12}$/.test(host.slice(serviceName.length+1)) && hex.test(caDigest??""),"activation_identity");
  // The independently read-back manifest is the trust source; RENDER_* fields
  // are additional runtime guards, not proof of the provider workspace.
  const identity=JSON.stringify({workspace,environment,service,host,run,revision,caDigest,deadline:env.CONTROL_DB_DEADLINE})+"\n";
  return {phase,expires,service,serviceName,run,revision,host,caDigest,identity};
}

function singleCertificate(pem) {
  requireOk(typeof pem==="string" && pem.length<=8192 &&
    /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem.trim()));
  return new X509Certificate(pem);
}
export function validateTls(cfg,caPem,leafPem,keyPem,now=Date.now()) {
  requireOk(cfg.phase==="activate");
  const ca=singleCertificate(caPem), leaf=singleCertificate(leafPem);
  const fingerprint=ca.fingerprint256.replaceAll(":","").toLowerCase();
  requireOk(ca.ca && ca.checkIssued(ca) && ca.verify(ca.publicKey) && fingerprint===cfg.caDigest &&
    ca.validFromDate.getTime()<=now && ca.validToDate.getTime()>=cfg.expires &&
    !leaf.ca && leaf.checkIssued(ca) && leaf.verify(ca.publicKey) &&
    leaf.checkHost(cfg.host,{subject:"never",wildcards:false})===cfg.host &&
    leaf.subjectAltName?.split(", ").includes("DNS:"+cfg.host) &&
    leaf.validFromDate.getTime()<=now && leaf.validToDate.getTime()>=cfg.expires &&
    leaf.validToDate.getTime()<=cfg.expires+3600000 &&
    typeof keyPem==="string" && keyPem.length<=16384 && leaf.checkPrivateKey(createPrivateKey(keyPem)));
}

// A mount or Docker VOLUME alone does not establish Render disk persistence.
// Require independent provider mount/identity evidence before any activation.
export function classifyDisk(entries,oldIntent,oldReady,pgVersion,identity) {
  requireOk(entries.every(x=>["lost+found",data,intent,ready].includes(x)));
  if(oldIntent===null && oldReady===null && pgVersion===null)
    { requireOk(!entries.includes(data)); return "fresh"; }
  requireOk(oldIntent===identity && oldReady===identity && pgVersion==="17" &&
    entries.includes(data) && entries.includes(intent) && entries.includes(ready));
  return "resume";
}
function mountConfirmed() {
  return readFileSync("/proc/self/mountinfo","utf8").split("\n").some(line=>line.split(" ")[4]===mount);
}
function secureMarker(name) {
  const path=join(mount,name);
  if(!existsSync(path)) return null;
  const stat=lstatSync(path);
  requireOk(stat.isFile() && stat.uid===0 && (stat.mode&0o077)===0 && stat.size<=4096);
  return readFileSync(path,"utf8");
}
function readVersion() {
  const path=join(mount,data);
  if(!existsSync(path)) return null;
  const stat=lstatSync(path);
  requireOk(stat.isDirectory() && (stat.mode&0o077)===0);
  const version=join(path,"PG_VERSION");
  if(!existsSync(version)) return null;
  requireOk(lstatSync(version).isFile());
  return readFileSync(version,"utf8").trim();
}
function marker(name,identity) {
  const fd=openSync(join(mount,name),"wx",0o600);
  try { writeFileSync(fd,identity); fsyncSync(fd); } finally { closeSync(fd); }
  const parent=openSync(mount,"r");
  try { fsyncSync(parent); } finally { closeSync(parent); }
}
function tls(cfg) {
  // These are the exact private runtime copies used by postgres. The CA is
  // public material; the issuer's private key never belongs on this service.
  validateTls(cfg,readFileSync(join(tlsDir,"ca.pem"),"utf8"),
    readFileSync(join(tlsDir,"server.crt"),"utf8"),readFileSync(join(tlsDir,"server.key"),"utf8"));
}
function command(action,cfg) {
  if(action==="bootstrap") {
    requireOk(cfg.phase==="bootstrap" &&
      !["control-db-ca.pem","control-db.crt","control-db.key"].some(n=>existsSync("/etc/secrets/"+n)),"bootstrap_secret_mount");
    // Render private services need one listening port. This intentionally
    // accepts/ends TCP health connections, never starts/initializes PostgreSQL.
    const server=createServer(socket=>socket.destroy());
    server.maxConnections=8;
    server.listen(5432,"0.0.0.0");
    const close=()=>server.close();
    process.once("SIGTERM",close); process.once("SIGINT",close);
    setTimeout(close,Math.max(0,cfg.expires-Date.now())).unref();
    return;
  }
  requireOk(cfg.phase==="activate");
  if(action==="preflight") return;
  tls(cfg);
  requireOk(mountConfirmed());
  if(action==="validate") return;
  const oldIntent=secureMarker(intent), oldReady=secureMarker(ready), version=readVersion();
  if(action==="prepare") {
    const state=classifyDisk(readdirSync(mount),oldIntent,oldReady,version,cfg.identity);
    if(state==="fresh") {
      // A first sweep needs a 30-minute operation window plus four-hour
      // descendant retirement and two-hour outer retirement margins.
      requireOk(cfg.expires-Date.now()>23400000);
      marker(intent,cfg.identity);
    }
    console.info(state);
  } else if(action==="ready") {
    requireOk(oldIntent===cfg.identity && oldReady===null && version==="17" &&
      readdirSync(mount).every(x=>["lost+found",data,intent].includes(x)));
    marker(ready,cfg.identity);
  } else if(action==="remaining") {
    requireOk(classifyDisk(readdirSync(mount),oldIntent,oldReady,version,cfg.identity)==="resume");
    const seconds=Math.floor((cfg.expires-Date.now())/1000);
    requireOk(seconds>0);
    console.info(seconds);
  } else requireOk(false);
}
if(import.meta.main) {
  try {
    requireOk(process.argv.length===3,"command_shape");
    const cfg=config(process.env,readFileSync(revisionFile,"utf8"));
    command(process.argv[2],cfg);
  } catch (error) { console.error("private_control_db_unconfirmed category="+safeFailureCategory(error)); process.exitCode=78; }
}
