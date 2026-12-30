// Read-only external inspection. Not a scheduler, delete adapter or proof of cleanup.
import {readFileSync} from "node:fs";
import {verifyManifest,outerReadAdapter,inspectOuter} from "./outer-retirement.mjs";

try {
  const [action,manifestPath,trustPath,attestationPath,executorId]=process.argv.slice(2);
  if(action!=="inspect"||![5,7].includes(process.argv.length)||!manifestPath||!trustPath||
      process.env.RENDER!==undefined||process.env.CI!==undefined||process.env.GITHUB_ACTIONS!==undefined||
      process.env.OUTER_EXECUTOR_CONFIRM!=="outside-render-read-only"||
      !process.env.OUTER_RENDER_READ_KEY) throw Error("outer_inspect_preflight_failed");
  const manifest=JSON.parse(readFileSync(manifestPath,"utf8"));
  const trust=JSON.parse(readFileSync(trustPath,"utf8"));
  const scope=verifyManifest(manifest,trust);
  const buildSourceAttestationEnvelope=attestationPath?JSON.parse(readFileSync(attestationPath,"utf8")):undefined;
  const evidence=await inspectOuter(scope,outerReadAdapter(scope,process.env.OUTER_RENDER_READ_KEY),false,
    {buildSourceAttestationEnvelope,executorId});
  console.log(JSON.stringify({...evidence,mode:"GET-only",finalProof:false}));
} catch(error) {
  const code=error instanceof Error&&/^outer_[a-z0-9_]+$/.test(error.message)?error.message:"outer_inspection_unconfirmed";
  console.error(code);
  process.exitCode=1;
}
