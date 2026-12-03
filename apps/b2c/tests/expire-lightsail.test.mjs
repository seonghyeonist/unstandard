import assert from "node:assert/strict";
import test from "node:test";
import {expireLightsail} from "../ops/recovery/expire-lightsail.mjs";

test("Lightsail cleanup checks ownership and expiry, defaults to dry-run, and verifies removal", async () => {
  const rehearsalId = "a".repeat(32);
  const name = "unstandard-rehearsal-" + rehearsalId;
  const accountId = "123456789012";
  const region = "us-east-2";
  const arn = `arn:aws:lightsail:${region}:${accountId}:Instance/fixture`;
  const createdAt = "2026-12-02T00:00:00Z";
  const expiresAt = "2026-12-03T00:00:00Z";
  const inventory = {rehearsalId, name, accountId, region, arn, createdAt, expiresAt};
  let live = {arn, name, tags: [{key: "unstandard-rehearsal", value: rehearsalId}, {key: "unstandard-expires-at", value: expiresAt}]};
  let deletes = 0;
  const options = {now: Date.parse(expiresAt), describe: () => live, remove: () => { deletes++; }, sleep: () => {}};
  assert.equal(await expireLightsail(inventory, {...options, now: Date.parse(createdAt)}), "not_due");
  assert.equal(await expireLightsail(inventory, options), "would_delete");
  await assert.rejects(expireLightsail(inventory, {...options, apply: true, describe: () => ({...live, tags: []})}), /owner_mismatch/);
  await assert.rejects(expireLightsail(inventory, {...options, apply: true, describe: () => ({...live, isStaticIp: true})}), /billing_resources/);
  assert.equal(deletes, 0);
  await assert.rejects(expireLightsail(inventory, {...options, apply: true}), /deletion_unconfirmed/);
  assert.equal(await expireLightsail(inventory, {...options, apply: true, remove: () => { live = null; }}), "deleted");
  assert.equal(await expireLightsail(inventory, {...options, apply: true}), "absent");
  assert.equal(deletes, 1);
});
