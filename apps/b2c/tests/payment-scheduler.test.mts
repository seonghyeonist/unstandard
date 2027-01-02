import assert from "node:assert/strict";
import test from "node:test";
import { watchPayments } from "../server/payment-scheduler.mts";

test("worker retries serially, emits redacted errors and stops on abort", async () => {
  const stop = new AbortController();
  const alerts: string[] = [];
  let passes = 0, running = 0, overlap = false;
  await watchPayments(async () => {
    if (++running > 1) overlap = true;
    await new Promise(resolve => setTimeout(resolve, 8));
    running--;
    if (++passes === 1) throw new Error("sensitive");
    if (passes === 3) stop.abort();
    return passes === 2 ? 1 : 0;
  }, stop.signal, 4, alert => alerts.push(alert));
  assert.equal(overlap, false);
  assert.equal(passes, 3);
  assert.deepEqual(alerts.map(a => JSON.parse(a).failures), [1, 2]);
  assert.ok(!alerts.join("").includes("sensitive"));
  await assert.rejects(watchPayments(async () => 78, new AbortController().signal, 4,
    () => {}), /configuration_blocked/);
});
