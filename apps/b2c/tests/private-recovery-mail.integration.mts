import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {once} from "node:events";
import {Readable} from "node:stream";
import test from "node:test";
import {connectDatabase, databaseTarget} from "../db/client.mts";
import {oneRecoveryMail} from "../scripts/private-recovery-mail.mts";
import {readPrivateReceipt} from "../scripts/private-recovery-receipt.mts";
import {createAppServer} from "../server/http.mts";
import {createMailSink} from "../server/mail-delivery.mts";
import {createPaymentHandler} from "../server/payment-http.mts";
import {SyntheticPaymentProvider} from "../server/payment-provider.mts";
import {runPaymentJobs} from "../server/payment-worker.mts";
import {createPayments} from "../server/payments.mts";
import {createRepository} from "../server/repository.mts";

if (!databaseTarget().local || process.env.B2C_DB_FIXTURES !== "disposable-loopback")
  throw Error("private_mail_disposable_loopback_required");

// No verifier flags, external traffic, real key or mailbox. Keep jobs isolated
// from all other synthetic providers that use this disposable database.
for (const outcome of ["accepted", "429", "lost", "invalid", "after-accept"]) {
  test("protected recovery with in-memory provider: " + outcome, async t => {
    const {db, pool} = connectDatabase();
    t.after(() => pool.end());
    let now = Date.now();
    const clock = () => new Date(now);
    const origin = "https://synthetic.example.test";
    const email = randomUUID() + "@example.test";
    const provider = new SyntheticPaymentProvider(randomUUID(), clock);
    Object.assign(provider, {priceId: "mail-test-" + randomUUID()});
    const key = () => randomBytes(32).toString("hex");
    const payment = createPayments(db, provider, key(), origin, clock);
    const owner = key();
    const order = await payment.createOrder(randomUUID(), owner, "ko");
    const tx = await provider.getTransaction(order.transactionId!);
    provider.emails.set("fixture", email);
    Object.assign(tx, {customerId: "fixture", status: "completed", paidAt: clock(), settlementEmail: email});
    await payment.ingest({id: randomUUID(), type: "transaction.completed", occurredAt: clock(), payment: tx});
    const buyer = await payment.claim(order.id, owner);
    assert.equal(buyer.status, 200);

    const reviewKey = key();
    const server = createAppServer(createRepository(db, clock), origin, {
      reviewKey, live: false, checkoutPaused: true, payment: createPaymentHandler(payment, origin),
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const call = (route: string, body: object, authorized = true) =>
      fetch("http://127.0.0.1:" + address.port + "/api/b2c/recovery/" + route, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
        headers: {origin, "Content-Type": "application/json",
          ...(authorized ? {authorization: "Basic " + Buffer.from("b2c:" + reviewKey).toString("base64")} : {})},
        body: JSON.stringify(body),
      });
    assert.equal((await call("request", {email}, false)).status, 401);
    for (let n = 0; n < 2; n++) assert.equal((await call("request", {email})).status, 202);

    const receiptId = randomUUID();
    const observed: string[] = [];
    let calls = 0;
    let reservations = 0;
    let message = "";
    const adapter = await createMailSink({
      B2C_PAYMENT_MODE: "sandbox", B2C_ORIGIN: origin, B2C_TEST_MAIL_TRANSPORT: "resend-recovery",
      B2C_TEST_INBOX: email, B2C_TEST_MAIL_FROM: "sender@example.test", B2C_TEST_RESEND_KEY: "dummy",
    }, false, async (url, init) => {
      calls++;
      if (url !== "https://api.resend.com/emails" || init?.method !== "POST" || init.redirect !== "error")
        throw Error("unexpected_transport");
      message = JSON.parse(String(init.body)).text;
      if (outcome === "lost") throw Error("dummy response lost");
      if (outcome === "429") return Response.json({id: receiptId}, {status: 429});
      return Response.json({id: outcome === "invalid" ? [receiptId] : receiptId});
    }, id => { observed.push(id); });
    const guard = oneRecoveryMail(email, adapter, async () => { reservations++; });
    const work = await runPaymentJobs(db, payment, async message => {
      await guard.sink(message);
      if (message.kind === "recovery" && outcome === "after-accept") throw Error("worker_interrupted");
    });
    if (outcome !== "accepted") {
      assert.equal(work.retryable, 1);
      now += 61_000;
      const retry = await runPaymentJobs(db, payment, guard.sink);
      assert.equal(retry.retryable, 1);
      assert.deepEqual(observed, outcome === "after-accept" ? [receiptId] : []);
    } else {
      assert.deepEqual(work, {finished: 2, retryable: 0, exhausted: 0});
      assert.deepEqual(observed, [receiptId]);
      const line = message.trim().split("\n").at(-1)!;
      const link = await readPrivateReceipt(Readable.from([line + "\n"]));
      assert.ok(link.startsWith(origin + "/recover?lang=ko#token="));
      const claim = () => call("claim", {token: new URL(link).hash.slice(7)});
      const [ok, denied] = (await Promise.all([claim(), claim()])).sort((a, b) => a.status - b.status);
      assert.equal(ok.status, 200);
      assert.ok((await ok.json()).roomId === buyer.roomId && ok.headers.has("set-cookie"));
      assert.equal(denied.status, 404);
      assert.ok(!denied.headers.has("set-cookie"));
      assert.equal((await claim()).status, 404);
      assert.equal((await call("request", {email})).status, 202);
      let token = "";
      await runPaymentJobs(db, payment, async m => { token = new URL(m.url).hash.slice(7); });
      assert.ok(token && token !== new URL(link).hash.slice(7));
      now += 15 * 60_000 + 1;
      assert.equal((await call("claim", {token})).status, 404);
    }
    assert.deepEqual(guard.counts(), {attempts: 1, accepted: observed.length});
    assert.equal(reservations, 1);
    assert.equal(calls, 1);
  });
}
