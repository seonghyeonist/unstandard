import test from "node:test";
import assert from "node:assert/strict";
import {observePrivateMailDelivery} from "../scripts/private-mail-observation.mts";

const start = Date.parse("2026-12-28T00:00:00Z");
const scope = {providerReceiptId:"11111111-1111-4111-8111-111111111111",
  inbox:"approved.synthetic@gmail.com",start,end:start+900_000};
const record = {id:scope.providerReceiptId, message_id:"<independent+receipt@example.test>",
  from:"rehearsal@unstandard.app",to:[scope.inbox],subject:"[UNSTANDARD TEST] 접근 복구",
  created_at:"2026-12-28 00:00:01.674981+00",cc:null,bcc:null,reply_to:null,
  scheduled_at:null,last_event:"delivered"};
const page = (rows: unknown[] = [record]) => ({object:"list",has_more:false,data:rows});
const found = {message_ids:["fakegmailid"],next_page_token:null};
const run = (metadata: unknown, gmail: unknown = found) =>
  observePrivateMailDelivery(scope,async()=>metadata,async()=>gmail,start+2000);
const rejection = {message:"private_mail_delivery_unconfirmed"};

test("provider UUID correlates only to the actual RFC ID and approved inbox, returning no private metadata",async()=>{
  let calls = 0;
  const result = await observePrivateMailDelivery(scope,async()=>page(),async query=>{
    calls++;
    assert.deepEqual(query,{query:"rfc822msgid:independent+receipt@example.test deliveredto:approved.synthetic@gmail.com after:"+
      start/1000+" before:"+scope.end/1000+" -in:spam -in:trash",max_results:2});
    return found;
  },start+2000);
  assert.equal(calls,1);
  assert.deepEqual(result,{providerReceiptId:scope.providerReceiptId,deliveryMetadataCorrelated:true});
});

test("missing, duplicate, partial or malformed metadata never searches Gmail",async()=>{
  for(const metadata of [page([]),page([record,record]),{...page(),has_more:true},page([{...record,id:[record.id]}]),
    page([{...record,html:"synthetic secret"}]),null]) {
    await assert.rejects(observePrivateMailDelivery(scope,async()=>metadata,
      async()=>assert.fail("must not search Gmail"),start+2000),rejection);
  }
});

test("wrong envelope, status, time or recipient fails closed",async()=>{
  for(const patch of [
    {from:"other@example.test"},{to:[scope.inbox,"other@example.test"]},{to:["wrong@gmail.com"]},
    {cc:["unexpected@example.test"]},{bcc:["unexpected@example.test"]},{reply_to:["unexpected@example.test"]},
    {subject:"[UNSTANDARD TEST] 구매 확인"},{scheduled_at:"anything"},
    ...["sent","queued","bounced","suppressed","failed","delivery_delayed"].map(last_event=>({last_event})),
    {created_at:"2026-12-27T23:59:59Z"},{created_at:"2026-12-28T00:00:03Z"},
    {created_at:"2026-12-28T00:15:00Z"},{created_at:"2026-11-31T00:00:01Z"},
    {created_at:"2026-12-28T09:00:01+09:00"},
  ]) await assert.rejects(run(page([{...record,...patch}])),rejection);
});

test("missing or unsafe message ID is not inferred or passed to the search query",async()=>{
  for(const message_id of [undefined,record.id,"x@example.test","<x@example.test> OR from:other",
    "<x@y.test\n>","<x@y.test>\n","<x@y.test\" OR from:other>"]) {
    await assert.rejects(observePrivateMailDelivery(scope,async()=>page([{...record,message_id}]),
      async()=>assert.fail("must not search Gmail"),start+2000),rejection);
  }
});

test("acceptance or provider delivery alone never proves actual inbox correlation",async()=>{
  for(const gmail of [{message_ids:[]},{message_ids:["one","two"]},{message_ids:["one"],next_page_token:"next"},
    {message_ids:[["one"]]},{message_ids:["one\n"]},null]) await assert.rejects(run(page(),gmail),rejection);
  await assert.rejects(observePrivateMailDelivery(scope,async()=>page(),async()=>{throw Error("private secret");},start+2000),
    err=>err instanceof Error && err.message===rejection.message && !err.cause);
});

test("approved scope is validated before provider calls and frozen across awaits",async()=>{
  for(const patch of [{providerReceiptId:record.id+"\n"},{inbox:"a@gmail.com OR from:other"},{start:0},
    {end:scope.end+1},{end:start},{start:start+3000}]) {
    await assert.rejects(observePrivateMailDelivery({...scope,...patch},async()=>assert.fail("provider called"),
      async()=>found,start+2000),rejection);
  }
  const mutable={...scope};
  await observePrivateMailDelivery(mutable,async()=>{
    mutable.inbox="wrong@gmail.com";
    return page();
  },async({query})=>{
    assert(query.includes(scope.inbox));assert(!query.includes(mutable.inbox));return found;
  },start+2000);
});

test("another rehearsal send in the same window invalidates a unique matching provider receipt",async()=>{
  const extra={...record,id:"22222222-2222-4222-8222-222222222222",
    message_id:"<second@example.test>",last_event:"queued"};
  let searches=0;
  await assert.rejects(observePrivateMailDelivery(scope,async()=>page([record,extra]),
    async()=>{searches++;return found;},start+2000),rejection);
  assert.equal(searches,0);
  // Other historical runs and unrelated senders are allowed.
  await run(page([record,{...extra,created_at:"2026-12-27T23:59:59Z"},{...extra,
    id:"33333333-3333-4333-8333-333333333333",from:"other@example.test",message_id:null}]));
});

test("two provider receipts cannot share one RFC Message-ID as proof",async()=>{
  await assert.rejects(run(page([record,{...record,id:"22222222-2222-4222-8222-222222222222",
    from:"other@example.test"}])),rejection);
});

test("observer refuses a Gmail payload beyond the IDs-only contract",async()=>{
  for(const extra of [{body:"unexpected"},{messages:[]},{nextPageToken:"more"}])
    await assert.rejects(run(page(),{...found,...extra}),rejection);
});

test("malformed observer clocks and invalid RFC dot atoms never query Gmail",async()=>{
  for(const [now,id] of [[NaN,record.message_id],[start+2000,"<a..b@example.test>"],
      [start+2000,"<a@-invalid.test>"]] as const){
    let calls=0;
    await assert.rejects(observePrivateMailDelivery(scope,async()=>page([{...record,message_id:id}]),
      async()=>{calls++;return found;},now),rejection);
    assert.equal(calls,0);
  }
});
