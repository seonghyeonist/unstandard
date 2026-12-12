import {DurableObject} from "cloudflare:workers";
import {NeonRetirement} from "./neon-retirement.mjs";

// Private binding only. One fixed object per deployment and rehearsal.
export class Retirement extends DurableObject {
  arm() {
    if (!this.ctx.id.equals(this.env.RETIREMENT.idFromName(this.env.REHEARSAL_ID))) {
      throw Error("unexpected_retirement_object");
    }
    return new NeonRetirement(this.ctx, this.env).arm();
  }

  finish(run) {
    return new NeonRetirement(this.ctx, this.env).finish(run);
  }

  alarm() {
    return new NeonRetirement(this.ctx, this.env).alarm();
  }

  async status() {
    return (await this.ctx.storage.get("result")) ?? {
      alarm: await this.ctx.storage.getAlarm(),
      lastFailure: await this.ctx.storage.get("lastFailure"),
    };
  }
}
