import {execFileSync} from "node:child_process";
import test from "node:test";

test("PG17 bootstrap-bound absolute descendant retirement cutoff leaves independent outer cleanup margin",()=>{
  execFileSync(process.execPath,["ops/recovery/test-outer-cutoff.mjs"],{stdio:"inherit",timeout:60000});
});
