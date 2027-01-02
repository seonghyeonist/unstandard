import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { connectDatabase, databaseTarget } from "../db/client.mts";
import { orders } from "../db/schema.mts";
import { SyntheticPaymentProvider, sku } from "../server/payment-provider.mts";
import { createPayments } from "../server/payments.mts";
import { paymentBacklog, runPaymentJobs } from "../server/payment-worker.mts";
import { watchPayments } from "../server/payment-scheduler.mts";

test("scheduled sweeps drain three batches, defer failed work and detect retry exhaustion", async t => {
  assert.ok(databaseTarget().local && process.env.B2C_DB_FIXTURES === "disposable-loopback");
  const {db, pool} = connectDatabase();
  t.after(() => pool.end());
  let time = Date.parse("2026-01-10T00:00:00Z");
  const clock = () => new Date(time);
  const provider = new SyntheticPaymentProvider("fixture", clock);
  Object.defineProperty(provider, "priceId", {value: "scheduler-" + randomUUID()});
  const payment = createPayments(db, provider, "fixture", "http://localhost", clock);
  const rows: (typeof orders.$inferInsert)[] = [];
  for (let index = 0; index < 53; index++) {
    const id = randomUUID();
    const createdAt = new Date(time - 600_000 + index);
    const tx = await provider.createTransaction({id, createdAt});
    provider.transactions.set(tx.id, {...tx, status: "canceled"});
    if (index === 0) provider.transactions.delete(tx.id);
    rows.push({id, requestKey: randomUUID(), sku, usdCents: 899, priceId: provider.priceId,
      providerTx: tx.id, paymentMode: provider.mode, checkoutAttemptAt: createdAt, createdAt});
  }
  await db.insert(orders).values(rows);
  const stop = new AbortController();
  const batches: number[] = [];
  const run = () => runPaymentJobs(db, payment, async () => assert.fail("unexpected mail"));
  const start = performance.now();
  await watchPayments(async () => {
    if (batches.length === 2) stop.abort();
    try {
      const result = await run();
      batches.push(result.finished);
      return 0;
    } catch (error) {
      stop.abort();
      throw error;
    }
  }, stop.signal, 10);
  t.diagnostic(JSON.stringify({batches, durationMs: Math.ceil(performance.now() - start)}));
  assert.deepEqual(batches, [24,25,3]);
  assert.equal((await paymentBacklog(db, payment)).dead, 0);
  time += 300_000;
  assert.equal((await run()).retryable, 1);
  time += 300_000;
  assert.equal((await run()).exhausted, 1);
  time += 300_000;
  assert.equal((await paymentBacklog(db, payment)).dead, 1);
});
