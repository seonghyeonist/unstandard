import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {X509Certificate} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {config,classifyDisk,validateTls,safeFailureCategory} from "../ops/recovery/private-control-db.mjs";

const revision="f".repeat(40), run="0123456789abcdef";
const serviceName="unstandard-control-db-"+run, host=serviceName+"-abcd";
const now=Date.parse("2026-12-25T10:00:00.000Z");
const bootstrap={CONTROL_DB_PHASE:"bootstrap",CONTROL_DB_CONFIRM:"synthetic-control-db-v1",
  CONTROL_DB_WORKSPACE:"tea-dcm80n61egvs73dgg64g",CONTROL_DB_ENVIRONMENT:"evm-dcn0ubcipgvc73au2rn0",
  CONTROL_DB_RUN:run,CONTROL_DB_REVISION:revision,CONTROL_DB_DEADLINE:new Date(now+3600000).toISOString(),
  RENDER:"true",RENDER_SERVICE_TYPE:"pserv",RENDER_SERVICE_ID:"srv-synthetic",RENDER_SERVICE_NAME:serviceName};
const activated={...bootstrap,CONTROL_DB_PHASE:"activate",CONTROL_DB_HOST:host,
  CONTROL_DB_EXPECT_SERVICE_ID:"srv-synthetic",CONTROL_DB_CA_SHA256:"a".repeat(64)};

test("private PG17 bootstrap rejects foreign resources, credentials, public services and unbounded deadlines",()=>{
  assert.equal(config(bootstrap,revision,now).phase,"bootstrap");
  for(const patch of [{CONTROL_DB_WORKSPACE:"tea-other"},{CONTROL_DB_ENVIRONMENT:"evm-other"},
    {RENDER_SERVICE_TYPE:"web"},{RENDER_EXTERNAL_HOSTNAME:"fixture.onrender.com"},{RENDER_GIT_COMMIT:revision},
    {RENDER_SERVICE_NAME:"other"},{IS_PULL_REQUEST:"true"},{B2C_DATABASE_URL:"forbidden"},
    {POSTGRES_PASSWORD:"forbidden"},{NEON_API_KEY:"forbidden"},{CONTROL_DB_HOST:host},
    {CONTROL_DB_CA_SHA256:"b".repeat(64)},{CONTROL_DB_DEADLINE:new Date(now-1000).toISOString()},
    {CONTROL_DB_DEADLINE:new Date(now+86400001).toISOString()}])
    assert.throws(()=>config({...bootstrap,...patch},revision,now),/unconfirmed/);
});
test("private PG17 startup diagnostics use only static fail-closed categories",()=>{
  const invalid=[
    [{RENDER:"false"},"runtime_provider"],
    [{RENDER_SERVICE_TYPE:"web"},"runtime_type"],
    [{RENDER_SERVICE_NAME:"fixture-sensitive-value"},"runtime_service_name"],
    [{RENDER_SERVICE_ID:"fixture-sensitive-value"},"runtime_service_id"],
    [{RENDER_EXTERNAL_HOSTNAME:"fixture-sensitive-value"},"runtime_public_url"],
    [{RENDER_GIT_COMMIT:"fixture-sensitive-value"},"runtime_git_commit"],
    [{IS_PULL_REQUEST:"true"},"runtime_pull_preview"],
    [{CONTROL_DB_CONFIRM:"fixture-sensitive-value"},"confirmation"],
    [{CONTROL_DB_WORKSPACE:"fixture-sensitive-value"},"workspace_environment"],
    [{CONTROL_DB_RUN:"fixture-sensitive-value",RENDER_SERVICE_NAME:"unstandard-control-db-fixture-sensitive-value"},"run_or_revision"],
    [{CONTROL_DB_REVISION:"fixture-sensitive-value"},"revision_mismatch"],
    [{CONTROL_DB_DEADLINE:"fixture-sensitive-value"},"deadline"],
    [{POSTGRES_PASSWORD:"fixture-sensitive-value"},"forbidden_credential"],
    [{CONTROL_DB_HOST:"fixture-sensitive-value"},"bootstrap_activation_fields"],
  ];
  for(const [patch,category] of invalid){
    assert.throws(()=>config({...bootstrap,...patch},revision,now),error=>{
      assert.equal(safeFailureCategory(error),category);
      assert.equal(error.message,"private_control_db_unconfirmed");
      assert.ok(!String(error).includes("fixture-sensitive-value"));
      return true;
    });
  }
  assert.equal(safeFailureCategory(new Error("fixture-sensitive-value")),"other");
});
test("activation requires exact short internal host, independently read-back service ID and CA pin",()=>{
  const cfg=config(activated,revision,now);
  assert.equal(cfg.host,host);
  assert.match(cfg.identity,/evm-dcn0ubcipgvc73au2rn0/);
  for(const patch of [{CONTROL_DB_EXPECT_SERVICE_ID:"srv-different"},{CONTROL_DB_HOST:host+".render.com"},
    {CONTROL_DB_HOST:"10.1.2.3"},{CONTROL_DB_HOST:"unstandard-control-db-other-abcd"},{CONTROL_DB_CA_SHA256:"short"},
    {CONTROL_DB_REVISION:"b".repeat(40)},{CONTROL_DB_PHASE:"unknown"}])
    assert.throws(()=>config({...activated,...patch},revision,now),/unconfirmed/);
});
test("private PG17 disk identity refuses unrelated or incomplete initialization; exact same run resumes",()=>{
  const id=config(activated,revision,now).identity;
  const entries=["control-pg17",".unstandard-control-intent",".unstandard-control-ready"];
  assert.equal(classifyDisk(["lost+found"],null,null,null,id),"fresh");
  assert.equal(classifyDisk(entries,id,id,"17",id),"resume");
  for(const [list,a,b,version] of [[["unrelated"],null,null,null],[["control-pg17"],null,null,null],
    [entries,id,null,"17"],[entries,"other",id,"17"],[entries,id,id,"18"],[entries,id,id,null],[entries,id,"other","17"]])
    assert.throws(()=>classifyDisk(list,a,b,version,id),/unconfirmed/);
});

const openssl=spawnSync("openssl",["version"],{stdio:"ignore"});
test("private PG17 rejects untrusted, mismatched, CN-only and overlong leaf certificates",{
  skip:openssl.error?.code==="ENOENT"?"OpenSSL CLI unavailable":false,
},()=>{
  assert.equal(openssl.status,0);
  const dir=mkdtempSync(join(tmpdir(),"control-db-cert-"));
  try {
    const command=(...args)=>execFileSync("openssl",args,{cwd:dir,stdio:"ignore",timeout:10000});
    const root=name=>command("req","-x509","-newkey","rsa:2048","-nodes","-keyout",name+".key","-out",name+".pem",
      "-days","2","-subj","/CN=synthetic test CA "+name,"-addext","basicConstraints=critical,CA:TRUE","-addext","keyUsage=critical,keyCertSign,cRLSign");
    const leaf=(name,issuer,serial,san,days="1")=>{
      command("req","-new","-newkey","rsa:2048","-nodes","-keyout",name+".key","-out",name+".csr","-subj","/CN="+host,
        ...(san?["-addext","subjectAltName=DNS:"+san]:[]));
      command("x509","-req","-in",name+".csr","-CA",issuer+".pem","-CAkey",issuer+".key","-set_serial",serial,
        "-days",days,"-copy_extensions","copy","-out",name+".pem");
    };
    root("trusted"); root("other");
    leaf("good","trusted","1",host); leaf("wrong-san","trusted","2","wrong.internal");
    leaf("cn-only","trusted","3"); leaf("wrong-ca","other","1",host); leaf("overlong","trusted","4",host,"2");
    const read=name=>readFileSync(join(dir,name),"utf8");
    const ca=read("trusted.pem");
    const pin=new X509Certificate(ca).fingerprint256.replaceAll(":","").toLowerCase();
    // Certificate validity is bound to a 23.5h pilot for this synthetic test.
    const cfg=config({...activated,CONTROL_DB_CA_SHA256:pin,
      CONTROL_DB_DEADLINE:new Date(Date.now()+84600000).toISOString()},revision);
    validateTls(cfg,ca,read("good.pem"),read("good.key"));
    for(const name of ["wrong-san","cn-only","wrong-ca","overlong"])
      assert.throws(()=>validateTls(cfg,ca,read(name+".pem"),read(name+".key")),/unconfirmed/);
    assert.throws(()=>validateTls(cfg,ca,read("good.pem"),read("wrong-san.key")),/unconfirmed/);
    assert.throws(()=>validateTls({...cfg,caDigest:"a".repeat(64)},ca,read("good.pem"),read("good.key")),/unconfirmed/);
    assert.throws(()=>validateTls(cfg,ca+ca,read("good.pem"),read("good.key")),/unconfirmed/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test("private PG17 and P3 template keep TLS-only role allowlist and the required public bind",()=>{
  const hba=readFileSync(new URL("../ops/recovery/private-control-db.hba",import.meta.url),"utf8");
  const lines=hba.split("\n").filter(x=>x.trim()&&!x.startsWith("#"));
  assert.match(lines[0],/^local\s+all\s+postgres\s+peer$/);
  assert.match(lines[1],/^local\s+all\s+all\s+reject$/);
  assert.match(lines[2],/^hostnossl\s+all\s+all\s+all\s+reject$/);
  assert.equal(lines.filter(x=>x.startsWith("hostssl ")).length,3);
  assert.ok(lines.filter(x=>x.startsWith("hostssl ")).every(x=>x.includes("unstandard_control synthetic_planner,synthetic_approver,synthetic_runner,synthetic_observer,synthetic_mail,synthetic_gateway")&&x.endsWith("scram-sha-256")));
  assert.match(lines.at(-1),/^host\s+all\s+all\s+all\s+reject$/);
  const template=readFileSync(new URL("../ops/rehearsal/render.yaml.in",import.meta.url),"utf8");
  assert.match(template,/\{key: B2C_BIND_HOST, value: "0\.0\.0\.0"\}/);
});
