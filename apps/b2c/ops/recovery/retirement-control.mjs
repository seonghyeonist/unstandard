// The creator sends signed commands through an account-scoped Queue. No HTTP
// listener. Only the fixed DO is addressable. KV is a short-lived reply box.
const bytes = value => new TextEncoder().encode(value);
const hex32 = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

const retirementControl = {
  async queue(batch, env) {
    if (!hex32(env.REHEARSAL_ID) || !/^[a-f0-9]{64}$/.test(env.CONTROL_KEY) ||
        batch.queue !== env.CONTROL_QUEUE) throw Error("invalid_retirement_control");
    const key = await crypto.subtle.importKey("raw", bytes(env.CONTROL_KEY),
      {name: "HMAC", hash: "SHA-256"}, false, ["verify", "sign"]);
    for (const message of batch.messages) {
      const {run, id, action, until, signature} = message.body ?? {};
      if (!hex32(id)) { message.ack(); continue; }
      const valid = run === env.REHEARSAL_ID && ["arm", "finish", "status"].includes(action) &&
        Number.isSafeInteger(until) && until > Date.now() && until <= Date.now() + 120000 &&
        typeof signature === "string" && /^[A-Za-z0-9+/]{43}=$/.test(signature) &&
        await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(signature), c => c.charCodeAt(0)),
          bytes(JSON.stringify([run, id, action, until])));
      let result = {state: "rejected"};
      if (valid) {
        const stub = env.RETIREMENT.get(env.RETIREMENT.idFromName(run));
        try {
          if (action === "arm") result = await stub.arm();
          if (action === "finish") result = await stub.finish(run);
          if (action === "status") result = await stub.status();
        } catch {
          result = {state: "unconfirmed"};
        }
      }
      const payload = JSON.stringify({run: env.REHEARSAL_ID, id, at: Date.now(), result});
      const tag = await crypto.subtle.sign("HMAC", key, bytes(payload));
      await env.REPLIES.put(id, JSON.stringify({payload,
        signature: btoa(String.fromCharCode(...new Uint8Array(tag)))}), {expirationTtl: 600});
      message.ack();
    }
  },
};

export default retirementControl;
