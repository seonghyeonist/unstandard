import {controlTrustFromEnv,openControl} from "../../scripts/control-client.mts";
import {renderAdapter,tick} from "./render-retirement.mjs";
import {readFileSync} from "node:fs";

const actions = {
  reserve:["planner","select control.reserve($1,$2,$3,$4,$5,$6)"],
  arm:["approver","select control.arm($1,$2,$3)"],
  created:["planner","select control.bind_target($1,$2,$3,$4,$5,0)"],
  finish:["planner","select control.request_retirement($1,$2)"],
  attest:["observer","select control.attest($1,$2,$3,$4,$5,$6,$7)"],
  status:["observer",`select state,fence,next_try,lease_until,retirement_requested_at,provider_seen_at,observed,final_proof,
    control.bound_outer_deadline() as outer_deadline,control.effective_retirement_deadline(reserved_at) as effective_deadline,
    exists(select 1 from control.history where run=$1 and event='BREACH') as breached
    from control.jobs where run=$1`],
  tick:["runner"],
};
const env = process.env;
let client;
try {
  const action = process.argv[2];
  if (!Object.hasOwn(actions,action) || process.argv.length !== 3 || env.B2C_DATABASE_URL ||
      env.B2C_TEST_RESEND_KEY || env.B2C_POLAR_ACCESS_TOKEN) throw Error();
  const [role,sql] = actions[action];
  if (env.CONTROL_SIGNING_KEY || env.B2C_RECOVERY_LEDGER_KEY ||
      (action !== "tick" && env.SYNTHETIC_RENDER_KEY)) throw Error();
  if (action === "tick" && (env.SYNTHETIC_WORKSPACE !== "tea-dcm80n61egvs73dgg64g" ||
      !env.SYNTHETIC_RENDER_KEY || !/^[a-f0-9]{40}$/.test(env.CONTROL_REVISION) ||
      readFileSync("/app/revision","utf8") !== env.CONTROL_REVISION)) throw Error();
  client = await openControl(env.CONTROL_URL,env.CONTROL_HOST,"v12_"+role,controlTrustFromEnv(env));
  if (action === "tick") {
    const failures = await tick(client,job => renderAdapter(job,env.SYNTHETIC_WORKSPACE,env.SYNTHETIC_RENDER_KEY),
      signal => console.error(signal));
    if (failures) process.exitCode=1;
  } else {
    const args = JSON.parse(readFileSync(0,"utf8"));
    if (!Array.isArray(args) || args.some(x => typeof x !== "string")) throw Error();
    const result = await client.query(sql,args);
    if (result.rowCount !== 1) throw Error();
    console.log(JSON.stringify(action === "status" ? result.rows[0] : {action,committed:true}));
  }
} catch {
  console.error("control_action_unconfirmed");
  process.exitCode=1;
} finally { await client?.end().catch(() => {}); }
