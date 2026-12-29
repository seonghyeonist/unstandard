import {createHash,randomUUID} from "node:crypto";
import {sql} from "drizzle-orm";
import type {Database,Transaction} from "../db/client.mts";
import type {DiditSandbox} from "./didit.mts";
import type {HttpRequest} from "./request.mts";

type Purpose="buyer"|"partner";
function binding(role:Purpose,proof:string,target:string){
  if(!/^[a-f0-9]{64}$/.test(proof)||!(role==="buyer"?/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(target):
    role==="partner"&&/^[a-f0-9]{64}$/.test(target)))throw Error("age_binding");
  return createHash("sha256").update(JSON.stringify([role,proof,target])).digest("hex");
}

// Only injected by the isolated server. start() is a trusted server call, never
// an open endpoint. Supply a verified proof digest and request UUID/invite digest.
export function ageAdmission(db:Database,provider:DiditSandbox){
  const scope=provider.scope;
  async function start(role:Purpose,proof:string,target:string){
    try{
      const hash=binding(role,proof,target);
      const actor=createHash("sha256").update("sandbox-actor:"+proof).digest("hex");
      const op=await db.transaction(async tx=>{
        // Prevent a browser proof reserved as a buyer also being used as
        // a guest, including after the purchase proof is cleared on claim.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${actor},0))`);
        const conflict=await tx.execute(sql`select 1 from b2c.didit_attempt
          where scope=${scope} and actor=${actor} and purpose<>${role} limit 1`);
        if(conflict.rowCount!==0)throw Error();
        const id=randomUUID();
        const inserted=await tx.execute(sql`insert into b2c.didit_attempt(operation,scope,actor,purpose,binding,expires)
          values(${id},${scope},${actor},${role},${hash},clock_timestamp()+interval '15 minutes')
          on conflict(binding) do nothing returning operation`);
        if(inserted.rowCount===1){
          const debit=await tx.execute(sql`update b2c.didit_budget set remaining_cents=remaining_cents-30
            where singleton and remaining_cents>=30 and deadline>clock_timestamp()+interval '15 minutes'`);
          if(debit.rowCount!==1)throw Error();
          return id;
        }
        const old=await tx.execute(sql`select operation from b2c.didit_attempt
          where binding=${hash} and scope=${scope} and expires>clock_timestamp()
          and state in ('reserved','waiting') for update`);
        if(old.rowCount!==1)throw Error();
        return String(old.rows[0].operation);
      });
      // Commit before I/O. Even ambiguous responses keep their debit. Same operation
      // and provider idempotency key for retries, never beyond the 15-minute lease.
      const result=await provider.start(op);
      const bound=await db.execute(sql`update b2c.didit_attempt set session_id=${result.session},state='waiting'
        where operation=${op} and scope=${scope} and expires>clock_timestamp()
        and (state='reserved' or (state='waiting' and session_id=${result.session}))`);
      if(bound.rowCount!==1)throw Error();
      return result.url;
    }catch{throw Error("age_start_unavailable");}
  }
  async function receive(req:HttpRequest){
    if(req.method!=="POST"||req.headers["content-type"]?.split(";")[0]!=="application/json"||
       (req.headers["content-encoding"]??"identity")!=="identity")return 400;
    const chunks:Buffer[]=[];
    let bytes=0;
    for await(const chunk of req.iterator({destroyOnReturn:false})){
      bytes+=chunk.length;
      if(bytes>262144)return 413;
      chunks.push(chunk);
    }
    let event;
    try{event=provider.verify(Buffer.concat(chunks),req.headers);}catch{return 401;}
    const {event:id,session,operation,status,createdAt}=event;
    // Invalidate any previous grant before external lookup. An older concurrent
    // lookup may only complete its own pending event.
    const result=await db.transaction(async tx=>{
      const row=await tx.execute(sql`select state,last_event_created_at,last_event_status from b2c.didit_attempt where scope=${scope}
        and operation=${operation} and session_id=${session} and expires>clock_timestamp() for update`);
      if(row.rowCount!==1)return 403;
      if(["used","denied"].includes(String(row.rows[0].state)))return 200;
      const seen=await tx.execute(sql`insert into b2c.didit_event(event_id,operation)
        values(${id},${operation}) on conflict do nothing returning event_id`);
      if(!seen.rowCount)return 200;
      const previous=row.rows[0];
      // Dispatch timestamps change on retries. Only the signed creation timestamp
      // orders provider events. Conflicting statuses in one second are ambiguous.
      if(previous.last_event_created_at!==null&&Number(previous.last_event_created_at)>createdAt)return 200;
      const ambiguous=previous.last_event_created_at!==null&&Number(previous.last_event_created_at)===createdAt&&
        previous.last_event_status!==status;
      const waiting=status==="In Progress"||status==="Not Started";
      const state=ambiguous?"denied":status==="Approved"||waiting?"waiting":"denied";
      await tx.execute(sql`update b2c.didit_attempt set state=${state},pending_event=${id},
        last_event_created_at=${createdAt},last_event_status=${status} where operation=${operation}`);
      return !ambiguous&&status==="Approved"?0:200;
    });
    if(result)return result;
    let valid=false;
    try{valid=await provider.approved(session,operation);}catch{ /* closed on lost decision */ }
    await db.execute(sql`update b2c.didit_attempt set state=${valid?"approved":"denied"}
      where operation=${operation} and session_id=${session} and scope=${scope} and pending_event=${id}
      and state='waiting' and expires>clock_timestamp()`);
    return 200;
  }
  async function consume(tx:Transaction,role:Purpose,proof:string,target:string){
    const row=await tx.execute(sql`update b2c.didit_attempt set state='used'
      where binding=${binding(role,proof,target)} and scope=${scope}
      and state='approved' and expires>clock_timestamp()`);
    return row.rowCount===1;
  }
  async function prune(){
    await db.execute(sql`delete from b2c.didit_attempt where expires<=clock_timestamp()-interval '24 hours'`);
  }
  return {start,receive,consume,prune};
}
export type AgeAdmission=ReturnType<typeof ageAdmission>;
