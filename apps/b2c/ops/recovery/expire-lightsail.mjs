import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

export async function expireLightsail(inventory, {
  now = Date.now(), apply = false, describe, remove, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const {rehearsalId, name, arn, accountId, region, createdAt, expiresAt} = inventory;
  const created = Date.parse(createdAt);
  const expires = Date.parse(expiresAt);
  if (!/^[a-f0-9]{32}$/.test(rehearsalId) || name !== "unstandard-rehearsal-" + rehearsalId ||
      !/^\d{12}$/.test(accountId) || !/^[a-z]{2}-[a-z]+-\d$/.test(region) ||
      !arn.startsWith(`arn:aws:lightsail:${region}:${accountId}:Instance/`) ||
      !Number.isFinite(created) || !Number.isFinite(expires) || expires <= created ||
      expires - created > 24 * 60 * 60 * 1000) {
    throw new Error("invalid_rehearsal_inventory");
  }
  if (now < expires) return "not_due";
  const matches = (instance) => instance.arn === arn && instance.name === name &&
    instance.tags?.some(tag => tag.key === "unstandard-rehearsal" && tag.value === rehearsalId) &&
    instance.tags?.some(tag => tag.key === "unstandard-expires-at" && tag.value === expiresAt);
  const current = await describe(name);
  if (!current) return "absent";
  if (!matches(current)) throw new Error("rehearsal_owner_mismatch");
  if (current.isStaticIp || current.hardware?.disks?.some(disk => !disk.isSystemDisk)) {
    throw new Error("unexpected_rehearsal_billing_resources");
  }
  if (!apply) return "would_delete";
  await remove(name);
  for (let attempt = 0; attempt < 12; attempt++) {
    const remaining = await describe(name);
    if (!remaining) return "deleted";
    if (!matches(remaining)) throw new Error("rehearsal_resource_replaced");
    await sleep(5_000);
  }
  throw new Error("rehearsal_deletion_unconfirmed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, flag, ...extra] = process.argv.slice(2);
  if (!path || extra.length || (flag && flag !== "--apply")) throw new Error("usage: expire-lightsail.mjs inventory.json [--apply]");
  const inventory = JSON.parse(readFileSync(path, "utf8"));
  const call = (service, ...args) => JSON.parse(execFileSync("aws",
    [service, ...args, "--region", inventory.region, "--output", "json", "--no-cli-pager"],
    {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000}));
  const result = await expireLightsail(inventory, {
    apply: flag === "--apply",
    describe(name) {
      if (call("sts", "get-caller-identity").Account !== inventory.accountId) throw new Error("rehearsal_account_mismatch");
      try {
        return call("lightsail", "get-instance", "--instance-name", name).instance;
      } catch (error) {
        if (/\(NotFoundException\)/.test(String(error.stderr))) return null;
        throw new Error("rehearsal_lookup_failed");
      }
    },
    remove(name) {
      call("lightsail", "delete-instance", "--instance-name", name);
    },
  });
  console.info(result);
}
