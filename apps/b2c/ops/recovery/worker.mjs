import { DurableObject } from "cloudflare:workers";
import { handleRecoveryRequest } from "../../server/recovery-coordinator.mjs";

export class RecoveryAuthority extends DurableObject {
  fetch(request) {
    return handleRecoveryRequest(this.ctx.storage, this.env, request);
  }
}

const worker = {
  fetch(request, env) {
    return env.AUTHORITY.getByName("unstandard-b2c-recovery-v1").fetch(request);
  },
};

export default worker;
