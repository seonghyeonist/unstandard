import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

export async function expireLightsail(inventory, {
  now = Date.now(), apply = false, describe, listByName, remove,
  sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const {rehearsalId, name, arn, accountId, region, createdAt, createBy, expiresAt} = inventory;
  const created = Date.parse(createdAt);
  const expires = Date.parse(expiresAt);
  const createDeadline = Date.parse(createBy ?? expiresAt);
  const arnPrefix = `arn:aws:lightsail:${region}:${accountId}:Instance/`;
  const validArn = (value) => typeof value === "string" && value.startsWith(arnPrefix) && value.length > arnPrefix.length;
  if (!/^[a-f0-9]{32}$/.test(rehearsalId) || name !== "unstandard-rehearsal-" + rehearsalId ||
      !/^\d{12}$/.test(accountId) || !/^[a-z]{2}-[a-z]+-\d$/.test(region) ||
      (arn == null ? createBy == null : !validArn(arn)) ||
      !Number.isFinite(created) || !Number.isFinite(expires) || expires <= created ||
      !Number.isFinite(createDeadline) || createDeadline < created || createDeadline > expires ||
      expires - created > 24 * 60 * 60 * 1000) {
    throw new Error("invalid_rehearsal_inventory");
  }
  if (now < expires) return "not_due";
  let boundArn = arn;
  const matches = (instance) => {
    const instanceCreated = typeof instance.createdAt === "number"
      ? instance.createdAt * 1000
      : Date.parse(instance.createdAt);
    return instance.name === name && validArn(instance.arn) &&
      (boundArn == null || instance.arn === boundArn) &&
      instanceCreated >= created && instanceCreated <= createDeadline &&
      instance.tags?.some(tag => tag.key === "unstandard-rehearsal" && tag.value === rehearsalId) &&
      instance.tags?.some(tag => tag.key === "unstandard-expires-at" && tag.value === expiresAt);
  };
  let absentReads = 0;
  let deleteAttempts = 0;
  let nextDeleteAttempt = 0;
  let lastDeleteError;
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = await describe(name);
    const listed = await listByName(name);
    if (current === undefined || !Array.isArray(listed)) throw new Error("rehearsal_lookup_failed");
    if (listed.length > 1) throw new Error("rehearsal_target_ambiguous");
    const candidates = current === null ? listed : [current, ...listed];
    if (candidates.some((instance) => !matches(instance))) {
      throw new Error(deleteAttempts > 0 ? "rehearsal_resource_replaced" : "rehearsal_owner_mismatch");
    }
    absentReads = candidates.length === 0 ? absentReads + 1 : 0;
    if (absentReads === 2) return deleteAttempts > 0 ? "deleted" : "absent";
    if (current !== null && listed[0]?.arn === current.arn) {
      boundArn = current.arn;
      if (candidates.some(instance => instance.isStaticIp || instance.hardware?.disks?.some(disk => !disk.isSystemDisk))) {
        throw new Error("unexpected_rehearsal_billing_resources");
      }
      if (!apply) return "would_delete";
      if (attempt >= nextDeleteAttempt && deleteAttempts < 3) {
        deleteAttempts++;
        nextDeleteAttempt = attempt + 4;
        try {
          await remove(name);
        } catch (error) {
          lastDeleteError = error;
        }
      }
    }
    if (attempt < 11) await sleep(5_000);
  }
  throw new Error("rehearsal_deletion_unconfirmed", {cause: lastDeleteError});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, flag, ...extra] = process.argv.slice(2);
  if (!path || extra.length || (flag && flag !== "--apply")) throw new Error("usage: expire-lightsail.mjs inventory.json [--apply]");
  const inventory = JSON.parse(readFileSync(path, "utf8"));
  const call = (service, ...args) => JSON.parse(execFileSync("aws",
    [service, ...args, "--region", inventory.region, "--output", "json", "--no-cli-pager"],
    {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000}));
  if (call("sts", "get-caller-identity").Account !== inventory.accountId) throw new Error("rehearsal_account_mismatch");
  const result = await expireLightsail(inventory, {
    apply: flag === "--apply",
    describe(name) {
      try {
        return call("lightsail", "get-instance", "--instance-name", name).instance;
      } catch (error) {
        if (/\(NotFoundException\)/.test(String(error.stderr))) return null;
        throw new Error("rehearsal_lookup_failed");
      }
    },
    listByName(name) {
      return call("lightsail", "get-instances").instances.filter(instance => instance.name === name);
    },
    remove(name) {
      call("lightsail", "delete-instance", "--instance-name", name);
    },
  });
  console.info(result);
}
