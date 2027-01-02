import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import test from "node:test";
import {mkdir, mkdtemp, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {oneRecoveryMail, openRecoveryLedger, privateMailOrigin, recoveryScope} from "../scripts/private-recovery-mail.mts";

const to = "approved@example.test";
const mail = {to, id: "11111111-1111-4111-8111-111111111111", url: "https://fixture.example.test/recover?lang=ko",
  kind: "recovery"} as const;

test("private mail suppresses purchase and permits exactly one recovery attempt", async () => {
  const outgoing: Array<string | undefined> = [];
  const guard = oneRecoveryMail(to, async message => { outgoing.push(message.kind); }, async () => {});
  await guard.sink({...mail, kind: "purchase"});
  await assert.rejects(guard.sink({...mail, to: "other@example.test"}), /recipient_mismatch/);
  const a = guard.sink(mail);
  const b = assert.rejects(guard.sink(mail), /attempt_limit/);
  await Promise.all([a, b]);
  assert.deepEqual(outgoing, ["recovery"]);
  assert.deepEqual(guard.counts(), {attempts: 1, accepted: 1});
});

test("ambiguous or failed provider response does not permit a resend", async () => {
  const guard = oneRecoveryMail(to, async () => { throw new Error("unconfirmed"); }, async () => {});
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

test("a shared ledger blocks concurrent instances and survives an uncertain provider response", {skip: process.platform !== "linux"}, async () => {
  const path = await mkdtemp(join(tmpdir(), "private-mail-unit-"));
  const scope = {runId: "11111111-1111-4111-8111-111111111111", inbox: to, sender: "sender@example.test",
    origin: "https://fixture.example.test", revision: "a".repeat(40)};
  try {
    await writeFile(join(path, "scope.sha256"), recoveryScope(scope), {mode: 0o600});
    await assert.rejects(openRecoveryLedger(path, {...scope, runId: "22222222-2222-4222-8222-222222222222"}), /scope_mismatch/);
    await assert.rejects(openRecoveryLedger(path, {...scope, inbox: "other@example.test"}), /scope_mismatch/);
    let calls = 0;
    const send = async () => { calls++; throw new Error("delivery_unknown"); };
    const left = oneRecoveryMail(to, send, await openRecoveryLedger(path, scope));
    const right = oneRecoveryMail(to, send, await openRecoveryLedger(path, scope));
    await Promise.all([assert.rejects(left.sink(mail)), assert.rejects(right.sink(mail))]);
    assert.equal(calls, 1);
    await assert.rejects(openRecoveryLedger(path, scope), /attempt_already_reserved/);
  } finally {
    await rm(path, {recursive: true, force: true});
  }
});

test("independent Node processes cannot reserve the same slot", {skip: process.platform !== "linux"}, async () => {
  const path = await mkdtemp(join(tmpdir(), "private-mail-process-"));
  const scope = {runId: "11111111-1111-4111-8111-111111111111", inbox: to, sender: "sender@example.test",
    origin: "https://fixture.example.test", revision: "b".repeat(40)};
  try {
    await writeFile(join(path, "scope.sha256"), recoveryScope(scope), {mode: 0o600});
    const url = new URL("../scripts/private-recovery-mail.mts", import.meta.url).href;
    const child = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e",
      "import {openRecoveryLedger} from " + JSON.stringify(url) + "; const [path, scope] = process.argv.slice(1);" +
      "await (await openRecoveryLedger(path, JSON.parse(scope)))();", path, JSON.stringify(scope)]);
    const states = (await Promise.allSettled([child(), child()])).map(result => result.status).sort();
    assert.deepEqual(states, ["fulfilled", "rejected"]);
    await assert.rejects(openRecoveryLedger(path, scope), /attempt_already_reserved/);
  } finally {
    await rm(path, {recursive: true, force: true});
  }
});

test("a replacement mount path cannot reserve or send, even with a matching manifest", {skip: process.platform !== "linux"}, async () => {
  const root = await mkdtemp(join(tmpdir(), "private-mail-replaced-"));
  const path = join(root, "slot");
  const scope = {runId: "11111111-1111-4111-8111-111111111111", inbox: to, sender: "sender@example.test",
    origin: "https://fixture.example.test", revision: "c".repeat(40)};
  try {
    await mkdir(path, {mode: 0o700});
    await writeFile(join(path, "scope.sha256"), recoveryScope(scope), {mode: 0o600});
    const reserve = await openRecoveryLedger(path, scope);
    await rename(path, join(root, "old"));
    await mkdir(path, {mode: 0o700});
    await writeFile(join(path, "scope.sha256"), recoveryScope(scope), {mode: 0o600});
    const guard = oneRecoveryMail(to, async () => assert.fail("provider called"), reserve);
    await assert.rejects(guard.sink(mail), /identity_changed/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("the approved recipient and recovery payload survive mutation during reservation", async () => {
  const pending = {...mail};
  const sent: unknown[] = [];
  const guard = oneRecoveryMail(to, async message => { sent.push(message); }, async () => {
    Object.assign(pending, {to: "other@example.test", id: "replaced", kind: "purchase", url: "https://other.example.test/"});
  });
  await guard.sink(pending);
  assert.deepEqual(sent, [mail]);
  assert.deepEqual(guard.counts(), {attempts: 1, accepted: 1});
});
