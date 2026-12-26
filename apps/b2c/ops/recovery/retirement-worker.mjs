import {DurableObject} from "cloudflare:workers";
import {NeonRetirement} from "./neon-retirement.mjs";
export {default} from "./retirement-control.mjs";

// Private binding only. One fixed object per deployment and rehearsal.
export class Retirement extends DurableObject {
  #job() {
    if (!this.ctx.id.equals(this.env.RETIREMENT.idFromName(this.env.REHEARSAL_ID))) {
      throw Error("unexpected_retirement_object");
    }
    return new NeonRetirement(this.ctx, this.env, this.provider);
  }

  arm() { return this.#job().arm(); }
  finish(run) { return this.#job().finish(run); }
  alarm() { return this.#job().alarm(); }

  async status() {
    this.#job();
    return this.ctx.storage.transaction(async tx => ({
      object: this.ctx.id.toString(),
      lease: await tx.get("lease"),
      alarm: await tx.getAlarm(),
      round: await tx.get("round") ?? 0,
      lastFailure: await tx.get("lastFailure"),
      result: await tx.get("result"),
    }));
  }
}
