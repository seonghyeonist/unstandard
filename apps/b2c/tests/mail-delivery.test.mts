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
