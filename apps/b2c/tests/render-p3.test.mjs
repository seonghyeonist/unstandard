import test from "node:test";
import assert from "node:assert/strict";
import {alert, probe, supervise, validate} from "../ops/rehearsal/runtime.mjs";

const url = char => "https://unstandard-rehearsal-" + char.repeat(32) + ".onrender.com";
const env = {
  B2C_PAYMENT_MODE:"sandbox", B2C_AI_ENABLED:"false", B2C_SANDBOX_CHECKOUT_PAUSED:"true",
  B2C_ORIGIN:url("a"), B2C_REVISION:"f".repeat(40), B2C_SANDBOX_ACCESS_KEY:"a".repeat(64),
  B2C_RECOVERY_ADMISSION_REQUIRED:"true", B2C_DATABASE_URL:"postgres://fixture.invalid/unstandard_b2c",
  B2C_EXPECT_DB_HOST:"fixture.invalid", PROBE_ALERT_ORIGIN:url("b"), PROBE_ALERT_KEY:"b".repeat(64),
};

test("rehearsal rejects live settings, management keys, product origins and unpinned databases", () => {
  validate(env);
  for (const bad of [{B2C_LIVE_CHECKOUT:"enabled"}, {CONTROL_URL:"fixture"}, {B2C_PAYMENT_MODE:"live"},
    {B2C_MAIL_CONTROL_URL:"bad"},{B2C_RECOVERY_LEDGER_KEY:"bad"},{RECOVERY_VERIFIER_TOKEN:"bad"},
    {B2C_AI_ENABLED:"true"},{B2C_RECOVERY_ADMISSION_REQUIRED:"false"}, {B2C_SANDBOX_CHECKOUT_PAUSED:"false"},
    {B2C_ORIGIN:"https://unstandard.app"}, {B2C_EXPECT_DB_HOST:"another.invalid"}, {RENDER_GIT_COMMIT:"bad"}]) {
    assert.throws(() => validate({...env,...bad}));
  }
});

test("worker supervisor recovers a crash, keeps refund sweeps on stalls and stops on config failures", async () => {
  const states = [1,0,2,78], alerts = [];
  const status = await supervise(new AbortController().signal, async () => states.shift(),
    async (code,id) => alerts.push([code,id]), async () => {});
  assert.equal(status,78);
  assert.deepEqual(alerts.map(([code]) => code),[1,2,78]);
  assert.equal(new Set(alerts.map(a => a[1])).size,3);
  let attempts = 0;
  assert.equal(await supervise(new AbortController().signal,async () => { attempts++; return 1; },
    async () => {},async () => {}),1);
  assert.equal(attempts,4);
});

test("external alert requires a distinct host and matching acknowledgement", async () => {
  const ack = async (path,init) => {
    assert.equal(path,env.PROBE_ALERT_ORIGIN + "/worker-alert");
    assert.equal(init.redirect,"error");
    assert.deepEqual(JSON.parse(init.body),{alert:"payment_worker_failed",exit:78,id:"event",revision:env.B2C_REVISION});
    return new Response(null,{status:204,headers:{"x-alert-id":"event"}});
  };
  await alert(env,78,"event",ack);
  await assert.rejects(alert({...env,PROBE_ALERT_ORIGIN:env.B2C_ORIGIN},78,"event",ack),/unconfirmed/);
  await assert.rejects(alert(env,78,"event",async () => new Response(null,{status:204})),/unconfirmed/);
});

test("external probe distinguishes auth and webhook errors, revision and exact-origin rejection", async () => {
  const fixture = bad => {
    let step = 0;
    return async (path,init) => {
      const i = step++;
      assert.ok(path.startsWith(env.B2C_ORIGIN + "/"));
      assert.equal(init.redirect,"error");
      assert.equal(Boolean(init.headers.authorization),[2,3,5,6].includes(i));
      if (i >= 4) assert.equal(init.body,"{}");
      if (i === 5) assert.notEqual(init.headers.origin,env.B2C_ORIGIN);
      if (i === 6) assert.equal(init.headers.origin,env.B2C_ORIGIN);
      const status = [204,401,204,401,401,403,503][i];
      const error = [,,,,"invalid_signature","origin","checkout_paused"][i];
      const headers = {"x-b2c-revision":bad === 0 ? "bad" : env.B2C_REVISION};
      return error ? Response.json({error: i === bad ? "wrong" : error},{status})
        : new Response(null,{status,headers});
    };
  };
  await probe(env,fixture(-1));
  for (const index of [0,4,5,6]) await assert.rejects(probe(env,fixture(index)),/unconfirmed/);
});
