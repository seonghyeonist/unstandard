// Private, single-run Durable Object. Deploy separately from the ledger.
// Only the trusted creator may access this binding. No public fetch route.
import {expireNeon, neonAuthority} from "./expire-neon.mjs";

export class NeonRetirement {
  constructor(ctx, env, request) {
    this.request = request;
    this.storage = ctx.storage;
    this.env = env;
  }

  // Creator must wait for a confirmed alarm before sending the create request.
  async arm() {
    const {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: organizationKey} = this.env;
    const start = Date.now();
    const lease = {org, run, start, createBy: start + 300000, due: start + 20 * 3600000};
    const authority = neonAuthority({org, run, organizationKey}, this.request);
    await expireNeon(lease, authority);
    const {active, recoverable} = await authority.inventory();
    if (active.length || recoverable.length) throw Error("neon_organization_not_empty");
    await this.storage.transaction(async tx => {
      if (await tx.get("lease")) throw Error("already_armed");
      await tx.put("lease", lease);
      await tx.setAlarm(lease.due);
    });
    if (await this.storage.getAlarm() !== lease.due || Date.now() >= lease.createBy) {
      throw Error("neon_alarm_unconfirmed");
    }
    return {...lease, name: "unstandard-rehearsal-" + run};
  }

  // The private creator closes the run. Never accept a target ID or URL.
  async finish(run) {
    return this.storage.transaction(async tx => {
      const lease = await tx.get("lease");
      if (!lease || lease.run !== run || run !== this.env.REHEARSAL_ID ||
          lease.org !== this.env.SYNTHETIC_ORG) throw Error("invalid_neon_lease");
      const result = await tx.get("result");
      if (result) return result;
      const now = Date.now();
      if (lease.due <= now || await tx.get("round")) return {state: "due"};
      // Close only after the original create window. Keep the 20h deadline
      // separately so early failures cannot consume all emergency retries.
      const due = Math.min(lease.due, Math.max(now, lease.createBy + 1));
      if (due < lease.due) {
        await tx.put("lease", {...lease, due, fallback: lease.fallback ?? lease.due});
        await tx.setAlarm(due);
      }
      return {state: "scheduled", due};
    });
  }

  async alarm() {
    // Alarm delivery is at least once. Claim a round and persist its next
    // eligible time atomically, before any provider call. A duplicate must
    // not consume the retries reserved for an outage or move them earlier.
    const maxRounds = 9;
    const claim = await this.storage.transaction(async tx => {
      const lease = await tx.get("lease");
      if (!lease || await tx.get("result")) return;
      const now = Date.now();
      const eligible = Math.max(lease.due, await tx.get("retryAt") ?? 0);
      if (now < eligible) {
        await tx.setAlarm(eligible);
        return;
      }
      const round = (await tx.get("round") ?? 0) + 1;
      if (round > maxRounds) throw Error("neon_retirement_exhausted");
      await tx.put("round", round);
      if (round < maxRounds) {
        const retry = now + 15 * 60000;
        // Retain a final recovery attempt after a prolonged provider outage.
        // Never abandon cleanup just because delivery missed the 24h target.
        const lastChance = lease.start + 1410 * 60000;
        const next = round === maxRounds - 1 ? Math.max(now + 60000, lastChance)
          : lease.fallback > now ? (round >= 4 ? lease.fallback : Math.min(retry, lease.fallback))
          : retry;
        await tx.put("retryAt", next);
        await tx.setAlarm(next);
      }
      return {lease, round};
    });
    if (!claim) return;
    const {lease, round} = claim;
    const bindings = {
      bindOnce: (org, run, id) => this.storage.transaction(async tx => {
        const existing = await tx.get("project");
        if (existing) return existing;
        await tx.put("project", id);
        return id;
      }),
      lookup: () => this.storage.get("project"),
    };
    const authority = neonAuthority({org: this.env.SYNTHETIC_ORG, run: this.env.REHEARSAL_ID,
      organizationKey: this.env.SYNTHETIC_ORG_KEY, bindings}, this.request);
    try {
      const result = await expireNeon(lease, authority);
      if (result.state !== "recoverable") throw Error("neon_retirement_unverified");
      await this.storage.transaction(async tx => {
        const verifiedAt = Date.now();
        await tx.put("result", {...result, verifiedAt,
          within24h: verifiedAt <= lease.start + 24 * 3600000});
        await tx.deleteAlarm();
      });
    } catch {
      await this.storage.put("lastFailure", {round, at: Date.now()});
      if (round === maxRounds) throw Error("neon_retirement_unverified");
    }
  }
}

