// Private, single-run Durable Object. Deploy separately from the ledger.
// Only the trusted creator may access this binding. No public fetch route.
import {expireNeon, neonAuthority} from "./expire-neon.mjs";

export class NeonRetirement {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  // Creator must wait for a confirmed alarm before sending the create request.
  async arm() {
    const {SYNTHETIC_ORG: org, REHEARSAL_ID: run, SYNTHETIC_ORG_KEY: organizationKey} = this.env;
    const start = Date.now();
    const lease = {org, run, start, createBy: start + 300000, due: start + 20 * 3600000};
    const authority = neonAuthority({org, run, organizationKey});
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

  async alarm() {
    const lease = await this.storage.get("lease");
    if (!lease || await this.storage.get("result")) return;
    if (Date.now() < lease.due) return this.storage.setAlarm(lease.due);
    const round = (await this.storage.get("round") ?? 0) + 1;
    if (round > 8) throw Error("neon_retirement_exhausted");
    // Schedule the fallback before network I/O. No other worker is required.
    await this.storage.transaction(async tx => {
      await tx.put("round", round);
      if (round < 8) await tx.setAlarm(Date.now() + 15 * 60000);
    });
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
      organizationKey: this.env.SYNTHETIC_ORG_KEY, bindings});
    try {
      const result = await expireNeon(lease, authority);
      if (result.state !== "recoverable") throw Error("neon_retirement_unverified");
      await this.storage.transaction(async tx => {
        await tx.put("result", {...result, verifiedAt: Date.now()});
        await tx.deleteAlarm();
      });
    } catch {
      await this.storage.put("lastFailure", {round, at: Date.now()});
      if (round === 8) throw Error("neon_retirement_unverified");
    }
  }
}
