import { setTimeout as sleep } from "node:timers/promises";

export class WorkerConfigurationBlocked extends Error {
  constructor() { super("payment_worker_configuration_blocked"); }
}

export async function watchPayments(run: () => Promise<number>, signal: AbortSignal,
  intervalMs = 60_000, report = console.error) {
  let failures = 0;
  while (!signal.aborted) {
    const started = Date.now();
    let exit = 1;
    try { exit = await run(); } catch { /* never emit raw provider errors */ }
    if (exit !== 0 && exit !== 2) {
      report(JSON.stringify({ alert: "payment_worker_failed", failures: ++failures, exit }));
      if (exit === 78) throw new WorkerConfigurationBlocked();
    } else failures = 0;
    const delay = failures ? intervalMs * Math.min(4, 2 ** (failures - 1)) :
      Math.max(intervalMs / 10, intervalMs - (Date.now() - started));
    try { await sleep(delay, undefined, {signal}); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}
