import assert from "node:assert/strict";
import test from "node:test";
import {expireLightsail} from "../ops/recovery/expire-lightsail.mjs";

const rehearsalId = "a".repeat(32);
const name = "unstandard-rehearsal-" + rehearsalId;
const accountId = "123456789012";
const region = "us-east-2";
const arn = `arn:aws:lightsail:${region}:${accountId}:Instance/fixture`;
const createdAt = "2026-12-02T00:00:00Z";
const createBy = "2026-12-02T00:10:00Z";
const expiresAt = "2026-12-02T20:00:00Z";
const reservation = {rehearsalId, name, accountId, region, createdAt, createBy, expiresAt};
const instance = {arn, name, createdAt: "2026-12-02T00:02:00Z", tags: [
  {key: "unstandard-rehearsal", value: rehearsalId},
  {key: "unstandard-expires-at", value: expiresAt},
]};
const expired = {now: Date.parse(expiresAt), sleep: () => {}};

test("Lightsail cleanup checks ownership and expiry, defaults to dry-run, and verifies removal", async () => {
  const inventory = {...reservation, arn};
  let live = instance;
  let deletes = 0;
  const options = {...expired, describe: () => live, listByName: () => live ? [live] : [], remove: () => { deletes++; }};
  assert.equal(await expireLightsail(inventory, {...options, now: Date.parse(createdAt)}), "not_due");
  assert.equal(await expireLightsail(inventory, options), "would_delete");
  await assert.rejects(expireLightsail(inventory, {...options, apply: true, describe: () => ({...live, tags: []})}), /owner_mismatch/);
  await assert.rejects(expireLightsail(inventory, {...options, apply: true, describe: () => ({...live, isStaticIp: true})}), /billing_resources/);
  assert.equal(deletes, 0);
  await assert.rejects(expireLightsail(inventory, {...options, apply: true}), /deletion_unconfirmed/);
  assert.equal(deletes, 3);
  assert.equal(await expireLightsail(inventory, {...options, apply: true, remove: () => { live = null; }}), "deleted");
  assert.equal(await expireLightsail(inventory, {...options, apply: true}), "absent");
  assert.equal(deletes, 3);
});

test("Lightsail cleanup recovers the ARN after a lost creation response and keeps checking after a lost deletion response", async () => {
  let live = {...instance, createdAt: Date.parse(instance.createdAt) / 1000};
  let reads = 0;
  let deletes = 0;
  const result = await expireLightsail(reservation, {
    ...expired, apply: true,
    describe: () => (++reads === 1 ? null : live),
    listByName: () => live ? [live] : [],
    remove: (target) => {
      assert.equal(target, name);
      deletes++;
      live = null;
      throw new Error("transport_timeout_after_delete");
    },
  });
  assert.equal(result, "deleted");
  assert.equal(reads, 4);
  assert.equal(deletes, 1);
});

test("Lightsail cleanup requires two consecutive absences from both lookups", async () => {
  let reads = 0;
  const result = await expireLightsail({...reservation, arn}, {
    ...expired, apply: true,
    describe: () => (++reads === 2 ? instance : null),
    listByName: () => [],
    remove: () => assert.fail("unconfirmed resource was deleted"),
  });
  assert.equal(result, "absent");
  assert.equal(reads, 4);
});

test("Lightsail cleanup stops on a duplicate, another creation window, or an inaccessible inventory", async () => {
  const options = {...expired, apply: true, describe: () => instance,
    remove: () => assert.fail("unconfirmed resource was deleted")};
  await assert.rejects(expireLightsail(reservation, {...options,
    listByName: () => [instance, {...instance, arn: `${arn}-other`}],
  }), /target_ambiguous/);
  const late = {...instance, createdAt: "2026-12-02T00:11:00Z"};
  await assert.rejects(expireLightsail(reservation, {...options,
    describe: () => late, listByName: () => [late],
  }), /owner_mismatch/);
  await assert.rejects(expireLightsail(reservation, {...options,
    listByName: () => { throw new Error("AccessDeniedException"); },
  }), /AccessDeniedException/);
});

test("Lightsail cleanup retries a delete that failed before reaching the provider", async () => {
  let live = instance;
  let deletes = 0;
  const result = await expireLightsail({...reservation, arn}, {
    ...expired, apply: true,
    describe: () => live,
    listByName: () => live ? [live] : [],
    remove: () => {
      if (++deletes === 1) throw new Error("transport_timeout_before_delete");
      live = null;
    },
  });
  assert.equal(result, "deleted");
  assert.equal(deletes, 2);
});

test("Lightsail cleanup refuses a replacement ARN after binding the reserved instance", async () => {
  let live = instance;
  let deletes = 0;
  await assert.rejects(expireLightsail(reservation, {
    ...expired, apply: true,
    describe: () => live,
    listByName: () => [live],
    remove: () => {
      deletes++;
      live = {...instance, arn: `${arn}-replacement`};
    },
  }), /resource_replaced/);
  assert.equal(deletes, 1);
});
