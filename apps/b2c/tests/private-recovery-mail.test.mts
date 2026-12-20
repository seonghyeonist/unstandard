import assert from "node:assert/strict";
import test from "node:test";
import {oneRecoveryMail, privateMailOrigin} from "../scripts/private-recovery-mail.mts";

const to = "approved@example.test";
const mail = {to, id: "11111111-1111-4111-8111-111111111111", url: "https://fixture.example.test/recover?lang=ko",
  kind: "recovery"} as const;

test("private mail suppresses purchase and permits exactly one recovery attempt", async () => {
  const outgoing: Array<string | undefined> = [];
  const guard = oneRecoveryMail(to, async message => { outgoing.push(message.kind); });
  await guard.sink({...mail, kind: "purchase"});
  await assert.rejects(guard.sink({...mail, to: "other@example.test"}), /recipient_mismatch/);
  const a = guard.sink(mail);
  const b = assert.rejects(guard.sink(mail), /attempt_limit/);
  await Promise.all([a, b]);
  assert.deepEqual(outgoing, ["recovery"]);
  assert.deepEqual(guard.counts(), {attempts: 1, accepted: 1});
});

test("ambiguous or failed provider response does not permit a resend", async () => {
  const guard = oneRecoveryMail(to, async () => { throw new Error("unconfirmed"); });
  await assert.rejects(guard.sink(mail), /unconfirmed/);
  await assert.rejects(guard.sink(mail), /attempt_limit/);
  assert.deepEqual(guard.counts(), {attempts: 1, accepted: 0});
});

test("private mail accepts only an isolated HTTPS origin and rejects fixture tunnel domains", () => {
  assert.equal(privateMailOrigin("https://fixture.example.test"), "https://fixture.example.test");
  for (const origin of ["http://127.0.0.1", "https://unstandard.app", "https://api.unstandard.app",
    "https://unstandard-m9qj.onrender.com", "https://x.trycloudflare.com", "https://x.lhr.life",
    "https://x.pinggy-free.link", "https://x.localhost.run", "https://fixture.example.test/path",
    "https://localhost", "https://app.localhost", "https://app.local", "https://app.internal", "https://127.0.0.1",
    "https://[::1]", "https://192.0.2.1", "https://fixture.example.test.", "https://unstandard-b2c-p2.onrender.com"]) {
    assert.throws(() => privateMailOrigin(origin), /private_recovery_mail_origin_required/);
  }
});
