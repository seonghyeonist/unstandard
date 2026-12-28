import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createMailSink } from "../server/mail-delivery.mts";
import { renderHelp } from "../server/support.mts";

const to = "inbox@example.test";
const env = {B2C_PAYMENT_MODE: "sandbox", B2C_TEST_INBOX: to, B2C_TEST_MAIL_FROM: "test@example.test",
  B2C_TEST_MAIL_TRANSPORT: "resend-isolated", B2C_TEST_RESEND_KEY: "fixture"};
const message = {id: randomUUID(), to, kind: "recovery" as const, url: "https://example.test/recover?lang=ko#token=private"};

test("isolated delivery uses stable keys, separate notices and no bearer data", async () => {
  const calls: Request[] = [];
  const sink = await createMailSink(env, false, async (url, init) => {
    calls.push(new Request(url, init));
    return Response.json({id: randomUUID()});
  });
  await sink(message);
  await sink(message);
  await sink({...message, kind: "purchase", url: "https://example.test/recover?lang=en"});
  await assert.rejects(sink({...message, to: "other@example.test"}));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].redirect, "error");
  const keys = calls.map(r => r.headers.get("Idempotency-Key"));
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
  const body = await calls[0].text();
  assert.match(body, /접근 복구/);
  assert.doesNotMatch(body, /private|token|https:|fixture/);
  assert.match(await calls[2].text(), /14 days/);
});

test("reject mixed, missing and live transport and mask provider errors", async () => {
  await assert.rejects(createMailSink({...env, B2C_LOCAL_MAIL_SINK: "/tmp"}, false));
  await assert.rejects(createMailSink({}, false));
  await assert.rejects((await createMailSink(env, true))(message), /live_mail_disabled/);
  for (const response of [new Response("sensitive", {status: 429}), Response.json({})]) {
    const sink = await createMailSink(env, false, async () => response);
    await assert.rejects(sink(message), {message: "test_mail_unconfirmed"});
  }
});

test("local retries only accept the identical delivery", async () => {
  const path = await mkdtemp(join(tmpdir(), "uns-mail-"));
  try {
    const send = await createMailSink({B2C_LOCAL_MAIL_SINK: path}, false);
    await send(message);
    await send(message);
    await assert.rejects(send({...message, to: "different@example.test"}));
    await assert.rejects(send({...message, id: "../escape"}));
    assert.equal((await readdir(path)).length, 1);
  } finally {
    await rm(path, {recursive: true, force: true});
  }
});

test("support offers localized requests only for a configured mailbox", () => {
  assert.match(renderHelp(true, to), /환불 요청/);
  assert.match(renderHelp(false, to), /Request data deletion/);
  assert.match(renderHelp(false, to), /mailto:inbox@example.test/);
  assert.doesNotMatch(renderHelp(false, to + "?bcc=bad"), /mailto:|bcc/);
});

test("transactional links bind mode, recipient, origin and kind across retries", async () => {
  for (const live of [true, false]) {
    const origin = live ? "https://unstandard.app" : "https://fixture.example.test";
    const settings = live ? {B2C_PAYMENT_MODE:"live", NODE_ENV:"production", B2C_ORIGIN:origin,
      B2C_LIVE_MAIL_CONFIRM:"deliver-b2c-live", B2C_LIVE_MAIL_FROM:env.B2C_TEST_MAIL_FROM,
      B2C_LIVE_RESEND_KEY:"fixture"} : {...env, B2C_ORIGIN:origin, B2C_TEST_MAIL_TRANSPORT:"resend-recovery"};
    const calls: Request[] = [];
    const sink = await createMailSink(settings, live, async (url, init) => {
      calls.push(new Request(url, init));
      if (calls.length === 1) throw new Error("private");
      return Response.json({id:randomUUID()});
    });
    const link = {...message, url:origin + "/recover?lang=ko#token=" + "x".repeat(43)};
    await assert.rejects(sink({...link,url:link.url.replace(origin, origin + ".invalid")}));
    await assert.rejects(sink({...link,kind:"purchase"}));
    if (!live) await assert.rejects(sink({...link,to:"other@example.test"}));
    await assert.rejects(sink(link), /^Error: delivery_unconfirmed$/);
    await sink(link);
    await sink({...link,kind:"purchase",url:origin + "/recover?lang=en"});
    assert.equal(calls.length,3);
    assert.equal(calls[0].headers.get("Idempotency-Key"),calls[1].headers.get("Idempotency-Key"));
    assert.ok((await calls[1].json()).text.includes("15분"));
    assert.ok((await calls[2].json()).text.includes("14 days"));
  }
});


test("rehearsal transactional receipt observer forwards only the exact provider UUID and redacts bad responses", async () => {
  const origin = "https://fixture.example.test";
  const settings = {...env, B2C_ORIGIN:origin, B2C_TEST_MAIL_TRANSPORT:"resend-recovery"};
  const link = {...message, url:origin + "/recover?lang=ko#token=" + "x".repeat(43)};
  const receipt = randomUUID();
  const observed: unknown[] = [];
  const record = (id: string) => { observed.push(id); };
  const accepted = await createMailSink(settings, false, async () => Response.json({
    id: receipt, other: "sensitive response body", link:link.url,
  }), record);
  await accepted(link);
  assert.deepEqual(observed, [receipt]);
  for (const response of [
    Response.json({id: [receipt]}),
    Response.json({id: receipt + "\n"}),
    Response.json({id: receipt + "\nsecret"}),
    Response.json({id: "not-a-uuid"}),
    Response.json({id: receipt}, {status: 429}),
    new Response("sensitive", {status: 200}),
  ]) {
    const bad = await createMailSink(settings, false, async () => response, record);
    await assert.rejects(bad(link), {message: "delivery_unconfirmed"});
  }
  assert.deepEqual(observed, [receipt]);
  await assert.rejects(createMailSink(env, false, async () => Response.json({id:receipt}), record),
    /private_receipt_observer_scope_invalid/);
  await assert.rejects(createMailSink({
    B2C_PAYMENT_MODE: "live", NODE_ENV: "production", B2C_ORIGIN: "https://unstandard.app",
    B2C_LIVE_MAIL_CONFIRM: "deliver-b2c-live", B2C_LIVE_MAIL_FROM: env.B2C_TEST_MAIL_FROM,
    B2C_LIVE_RESEND_KEY: "fixture",
  }, true, async () => Response.json({id:receipt}), record), /private_receipt_observer_scope_invalid/);
});

const strictReceiptOrigin = "https://fixture.example.test";
for (const [label, settings, live, url, error] of [
  ["isolated notice",env, false, message.url, "test_mail_unconfirmed"],
  ["sandbox transactional",{...env, B2C_ORIGIN:strictReceiptOrigin, B2C_TEST_MAIL_TRANSPORT:"resend-recovery"}, false,
    strictReceiptOrigin + "/recover?lang=ko#token=" + "x".repeat(43), "delivery_unconfirmed"],
  ["live transactional",{B2C_PAYMENT_MODE:"live", NODE_ENV:"production", B2C_ORIGIN:"https://unstandard.app",
    B2C_LIVE_MAIL_CONFIRM:"deliver-b2c-live", B2C_LIVE_MAIL_FROM:env.B2C_TEST_MAIL_FROM,
    B2C_LIVE_RESEND_KEY:"fixture"}, true,
    "https://unstandard.app/recover?lang=ko#token=" + "x".repeat(43), "delivery_unconfirmed"],
] as const) {
  test(label + " rejects non-string provider receipts instead of silently completing delivery", async () => {
    const receipt = randomUUID();
    for (const malformed of [[receipt], {id:receipt}, receipt + "\n", null]) {
      const sink = await createMailSink(settings, live, async () => Response.json({id:malformed}));
      await assert.rejects(sink({...message,url}), {message:error});
    }
    const sink = await createMailSink(settings, live, async () => Response.json({id:receipt}));
    await sink({...message,url});
  });
}
