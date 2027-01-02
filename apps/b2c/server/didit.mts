// https://docs.didit.me/integration/webhooks and /sessions-api/{create,retrieve}-session.
// Server-only. No environment switch, shared Sandbox destination or Live transport.
import {createHmac,timingSafeEqual} from "node:crypto";
import type {IncomingHttpHeaders} from "node:http";
type Pin={app:string;workflow:string;version:number;versionId:string};
type ObjectData=Record<string,unknown>;
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
function deny():never{throw Error("didit_unconfirmed");}
function object(v:unknown):ObjectData{
  if(!v||typeof v!=="object"||Array.isArray(v))deny();
  return v as ObjectData;
}
function canonical(v:unknown):string{
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  if(v&&typeof v==="object")return "{"+Object.keys(v).sort().map(k=>
    JSON.stringify(k)+":"+canonical(object(v)[k])).join(",")+"}";
  if(typeof v==="number"&&!Number.isFinite(v))deny();
  return JSON.stringify(v);
}
export function diditSandbox(config:Pin,secret:string,key:string,transport:typeof fetch){
  const pin=Object.freeze({...config});
  if(![pin.app,pin.workflow,pin.versionId].every(uuid)||!Number.isSafeInteger(pin.version)||pin.version<1||
     pin.app==="289892e0-8f35-45d1-b1e4-5b6f646b1530"||!secret.trim()||!key.trim()||secret===key)deny();
  const matches=(v:ObjectData)=>v.workflow_id===pin.workflow&&v.workflow_version===pin.version;
  async function request(path:string,code:number,operation?:string){
    try{
      const response=await transport("https://verification.didit.me/v3/session/"+path,{
        method:operation?"POST":"GET",redirect:"error",cache:"no-store",credentials:"omit",
        headers:{"x-api-key":key,"Content-Type":"application/json",...(operation?{"Idempotency-Key":operation}:{})},
        body:operation?JSON.stringify({workflow_id:pin.workflow,vendor_data:operation}):undefined,
        signal:AbortSignal.timeout(3500)});
      if(response.status!==code||response.redirected||response.headers.get("content-type")?.split(";")[0]!=="application/json")deny();
      return object(await response.json());
    }catch{deny();}
  }
  return {
    scope:[pin.app,pin.workflow,pin.version,pin.versionId].join(":"),
    async start(operation:string){
      if(!uuid(operation))deny();
      const r=await request("",201,operation);
      if(!matches(r)||r.vendor_data!==operation||!uuid(r.session_id)||r.reused!==false||
        r.status!=="Not Started"||typeof r.url!=="string"||
        !/^https:\/\/verify\.didit\.me\/(?:[a-z]{2}\/)?session\/[a-zA-Z0-9_-]+$/.test(r.url))deny();
      return {session:r.session_id,url:r.url};
    },
    verify(raw:Buffer,headers:IncomingHttpHeaders){
      try{
        if(!raw.length||raw.length>262144)deny();
        const payload=object(JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(raw)));
        const time=headers["x-timestamp"],v2=headers["x-signature-v2"],signature=v2??headers["x-signature"];
        if(typeof signature!=="string"||!/^[a-f0-9]{64}$/i.test(signature)||typeof time!=="string"||
          !/^[0-9]{10}$/.test(time)||payload.timestamp!==Number(time)||typeof payload.created_at!=="number"||
          !Number.isSafeInteger(payload.created_at)||payload.created_at<0||payload.created_at>Number(time)||Math.abs(Math.floor(Date.now()/1000)-Number(time))>300)deny();
        const mac=createHmac("sha256",secret).update(v2?canonical(payload):raw).digest();
        if(!timingSafeEqual(mac,Buffer.from(signature,"hex"))||!matches(payload)||payload.application_id!==pin.app||
          payload.environment!=="sandbox"||payload.business_session_id!==undefined||payload.session_kind==="business"||
          !["status.updated","data.updated"].includes(String(payload.webhook_type))||typeof payload.webhook_type!=="string"||
          !uuid(payload.session_id)||!uuid(payload.event_id)||!uuid(payload.vendor_data)||typeof payload.status!=="string")deny();
        return {event:payload.event_id,session:payload.session_id,operation:payload.vendor_data,status:payload.status,createdAt:payload.created_at};
      }catch{deny();}
    },
    async approved(session:string,operation:string){
      if(!uuid(session)||!uuid(operation))deny();
      const r=await request(session+"/decision/?include=events",200);
      // Only the independently reviewed KOR 19+ workflow may supply the age rule.
      // Do not request, derive, store or return dates of birth, document numbers or images.
      const passed=(value:unknown,node:string)=>{
        if(!Array.isArray(value)||value.length!==1)return false;
        const check=object(value[0]);
        return check.node_id===node&&check.status==="Approved"&&Array.isArray(check.warnings)&&check.warnings.length===0;
      };
      return matches(r)&&r.workflow_version_id===pin.versionId&&r.environment==="sandbox"&&
        r.session_id===session&&r.vendor_data===operation&&r.status==="Approved"&&
        r.blocklisted===false&&Array.isArray(r.activity_reviews)&&r.activity_reviews.length===0&&
        passed(r.id_verifications,"ocr")&&passed(r.liveness_checks,"liveness")&&passed(r.face_matches,"face_match");
    }
  };
}
export type DiditSandbox=ReturnType<typeof diditSandbox>;
