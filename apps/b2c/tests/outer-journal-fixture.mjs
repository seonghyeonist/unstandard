// A deterministic mock of pg's checkout, frontend TLS socket, and backend
// responses. The public CA is from the private-control test; no private key.
import pg from "pg";
import {X509Certificate} from "node:crypto";
import {TLSSocket} from "node:tls";

const ca="-----BEGIN CERTIFICATE-----\nMIIBfTCCAS+gAwIBAgIUKeF7/JyC2SMy7Sj/32Is3mvmt6cwBQYDK2VwMCwxKjAo\nBgNVBAMMIVVOU1RBTkRBUkQgc3ludGhldGljIFRFU1QgQ0Egb25seTAeFw0yNjEy\nMjUwNTAyMjVaFw0zNjEyMjIwNTAyMjVaMCwxKjAoBgNVBAMMIVVOU1RBTkRBUkQg\nc3ludGhldGljIFRFU1QgQ0Egb25seTAqMAUGAytlcAMhACLF09lIa7mjb1JfTHI7\nnyCVCir50bstFWYbCI9koS6ro2MwYTAdBgNVHQ4EFgQUv37Hd/x+KFjdz8DU5ZJR\nrElR1f4wHwYDVR0jBBgwFoAUv37Hd/x+KFjdz8DU5ZJRrElR1f4wDwYDVR0TAQH/\nBAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwBQYDK2VwA0EAHEthsHX/xh6AZX7fd7Pn\ntERVDDC9sEjZL4RU2q5ue/F3LcvKmjM18/GjEreHREqsnPcVqAL3/kk0pIxs+7nI\nDg==\n-----END CERTIFICATE-----";
export const journalTrust=Object.freeze({host:"journal.example.invalid",port:5432,database:"journal_db",
  user:"writer.test",role:"outer_writer",caSha256:new X509Certificate(ca).fingerprint256.replaceAll(":","").toLowerCase()});
export const journalCredentials=Object.freeze({ca,password:"mock-password-not-a-secret"});
export function mockJournal(ctx,faults={}){
  const calls=[],releases=[],options=[];
  ctx.mock.method(pg.Pool.prototype,"connect",async function(){
    const p=this.options;
    options.push({host:p.host,port:p.port,database:p.database,user:p.user,
      ca:p.ssl?.ca,rejectUnauthorized:p.ssl?.rejectUnauthorized,minVersion:p.ssl?.minVersion,
      noConnectionString:p.connectionString===undefined});
    const client=new pg.Client({...p,...faults.client});
    const socket=Object.create(TLSSocket.prototype);
    Object.defineProperties(socket,{
      encrypted:{value:faults.encrypted??true},authorized:{value:faults.authorized??true},
      getProtocol:{value:()=>faults.protocol??"TLSv1.3"},
      getPeerCertificate:{value:()=>faults.peer??{raw:Buffer.from("mock-not-certificate-bytes"),
        subjectaltname:"DNS:"+journalTrust.host}},
    });
    client.connection.stream=socket;
    let status=faults.initialState??"I", inserted=false;
    client.getTransactionStatus=()=>status;
    client.query=async(sql,params)=>{
      calls.push({sql,params});
      if(sql==="BEGIN"){status="T";return {command:"BEGIN"};}
      if(sql==="SET LOCAL search_path TO pg_catalog")return {command:"SET"};
      if(sql==="COMMIT"){
        if(faults.lostCommit||(faults.lostCommitAfterInsert&&inserted))throw Error("mock connection lost");
        status=faults.commitState??"I";
        return {command:faults.commitCommand??"COMMIT"};
      }
      if(sql.startsWith("SELECT pg_catalog.current_database()")){
        const row={database:journalTrust.database,role:journalTrust.role,session_role:journalTrust.role,
          pg17:true,trusted_path:true,durable:true,writable:true,backend_tls:true,restricted_role:true,no_memberships:true,journal_acl:true,
          ...faults.proof};
        return {command:"SELECT",rows:[row],rowCount:1};
      }
      if(sql.startsWith("INSERT INTO outer_guard.")){
        inserted=true;
        status=faults.afterInsertState??"T";
        return {command:"INSERT",rowCount:faults.rowCount??1};
      }
      throw Error("unexpected mock SQL");
    };
    client.release=destroy=>{releases.push(destroy);};
    return client;
  });
  return {calls,releases,options};
}
