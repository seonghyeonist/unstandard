import {execFileSync} from "node:child_process";
import test from "node:test";

test("PG17 control database survives worker loss and separates retirement and checkpoint roles", () => {
  execFileSync(process.execPath, ["ops/recovery/test-control.mjs"], {stdio: "inherit", timeout: 60000});
});
