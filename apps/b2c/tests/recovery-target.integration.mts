import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import pg from "pg";
import {databaseTarget} from "../db/client.mts";
import {verifyRecoveryConnection, type RecoveryTarget} from "../server/recovery-target.mts";

test("PG17 attests a restricted restore login and rejects a cloned marker or write privileges", async () => {
  const fixture = databaseTarget();
  if (!fixture.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") throw new Error("disposable PG17 required");
  const role = "restore_" + randomUUID().replaceAll("-", "");
  const secret = randomUUID();
  const target: RecoveryTarget = {host: "attested.example.com", port: 5432, database: "unstandard_b2c",
    role, lineage: randomUUID(), targetId: randomUUID()};
  const admin = new pg.Client({connectionString: fixture.value});
  await admin.connect();
  let createdSchema = false;
  let createdRole = false;
  const url = new URL(fixture.value);
  url.username = role;
  url.password = secret;
  const client = new pg.Client({connectionString: url.href});
  try {
    await admin.query("create schema b2c_recovery");
    createdSchema = true;
    await admin.query("create table b2c_recovery.target_identity (singleton boolean primary key check (singleton), lineage uuid not null, target_id uuid not null)");
    await admin.query("insert into b2c_recovery.target_identity values (true, $1, $2)", [target.lineage, target.targetId]);
    await admin.query(`create role ${role} login password '${secret}'`);
    createdRole = true;
    await admin.query(`grant usage on schema b2c_recovery to ${role}`);
    await admin.query(`grant select on b2c_recovery.target_identity to ${role}`);
    await client.connect();
    await verifyRecoveryConnection(client, target);
    await assert.rejects(verifyRecoveryConnection(client, {...target, targetId: randomUUID()}), /recovery_target_identity_mismatch/);
    await admin.query(`grant update (target_id) on b2c_recovery.target_identity to ${role}`);
    await assert.rejects(verifyRecoveryConnection(client, target), /recovery_target_identity_mismatch/);
  } finally {
    await client.end();
    if (createdSchema) await admin.query("drop schema b2c_recovery cascade");
    if (createdRole) await admin.query(`drop role ${role}`);
    await admin.end();
  }
});

test("PG17 fences a real replay transaction and rolls back if the external grant disappears", async () => {
  const {recoveryApprovalHash, rehearseOnRecoverySession, replayOnRecoverySession} = await import("../server/recovery-replay.mts");
  const fixture = databaseTarget();
  if (!fixture.local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") throw new Error("disposable PG17 required");
  const role = "restore_" + randomUUID().replaceAll("-", "");
  const writer = "writer_" + randomUUID().replaceAll("-", "");
  const secret = randomUUID();
  const deletedIds = Array.from({length: 104}, () => randomUUID());
  const [deleted] = deletedIds;
  const control = randomUUID();
  const fixtureIds = [...deletedIds, control];
  const target = {host: "attested.example.com", port: 5432, database: "unstandard_b2c" as const,
    role, lineage: randomUUID(), targetId: randomUUID(), organizationId: "org-fixture",
    projectId: "fixture", branchId: "br-fixture", parentBranchId: "br-parent", endpointId: "ep-fixture",
    rehearsal: {restorePointUtc: "2026-01-01T00:00:00Z", firstDeletionUtc: "2026-01-01T00:01:00Z",
      activeOrderId: control, settlementOrderId: deleted}};
  const url = new URL(fixture.value);
  url.username = role;
  url.password = secret;
  const client = new pg.Client({connectionString: url.href});
  const writerUrl = new URL(url);
  writerUrl.username = writer;
  const oldWriter = new pg.Client({connectionString: writerUrl.href});
  const restartedWriter = new pg.Client({connectionString: writerUrl.href});
  const admin = new pg.Client({connectionString: fixture.value});
  await admin.connect();
  try {
    await admin.query("create schema b2c_recovery");
    await admin.query("create table b2c_recovery.target_identity (singleton boolean primary key, lineage uuid, target_id uuid)");
    await admin.query("create table b2c_recovery.replay_approval (singleton boolean primary key, approval_hash text, expires_at timestamptz)");
    await admin.query("insert into b2c_recovery.target_identity values (true, $1, $2)", [target.lineage, target.targetId]);
    const {rows: [version]} = await admin.query("select hash from b2c_migration.__drizzle_migrations order by created_at desc, id desc limit 1");
    const approval = {target, operationId: randomUUID(), authority: "https://recovery.example.com/",
      revision: "a".repeat(40), migration: version.hash, fencingToken: "b".repeat(64),
      checkpoint: {lineage: target.lineage, generation: 1, records: deletedIds.length, sha256: "c".repeat(64), receiptHash: "d".repeat(64)}};
    await admin.query("insert into b2c_recovery.replay_approval values (true, $1, now() + interval '5 minutes')",
      [recoveryApprovalHash(approval)]);
    await admin.query(`create role ${role} login password '${secret}'; create role ${writer} login password '${secret}'`);
    await admin.query(`
      grant connect on database unstandard_b2c to ${role};
      grant usage on schema b2c_recovery, b2c_migration, b2c to ${role};
      grant select on all tables in schema b2c_recovery, b2c_migration, b2c to ${role};
      grant delete on b2c.rooms, b2c.recovery_tokens to ${role};
      grant update (payload, finished_at, lease_until) on b2c.jobs to ${role};
      grant usage on schema b2c to ${writer};
      grant select (order_id, expires_at), update (expires_at) on b2c.rooms to ${writer};
    `);
    await admin.query(`insert into b2c.orders (id, request_key, sku, usd_cents, price_id)
      select id, id, 'fixture', 899, 'fixture' from unnest($1::uuid[]) ids(id)`, [fixtureIds]);
    await admin.query(`insert into b2c.rooms (order_id, expires_at)
      select id, case when id = $2 then now() + interval '1 day' else now() end
      from unnest($1::uuid[]) ids(id)`, [fixtureIds, control]);
    await admin.query(`update b2c.orders set state = 'paid', paid_at = now(), provider_tx = id::text,
      payment_mode = 'synthetic' where id = any($1::uuid[])`, [[control, deleted]]);
    await admin.query(`insert into b2c.payment_events (event_id, event_type, provider_tx, order_id, occurred_at)
      values ($1, 'fixture.settled', $1, $2, now())`, [deleted, deleted]);
    await client.connect();
    await oldWriter.connect();
    oldWriter.on("error", () => {}); // This synthetic app connection will be terminated by the operator.
    const savedExpiry = async () => (await admin.query("select expires_at from b2c.rooms where order_id = $1",
      [control])).rows[0].expires_at;
    const controlExpiry = await savedExpiry();
    await oldWriter.query("begin");
    assert.equal((await oldWriter.query("update b2c.rooms set expires_at = clock_timestamp() where order_id = $1",
      [control])).rowCount, 1);
    const allow = async () => {};
    await assert.rejects(replayOnRecoverySession(client, approval, deletedIds, allow), /recovery_writers_still_connected_or_authorized/);
    await admin.query("revoke connect on database unstandard_b2c from public");
    await assert.rejects(replayOnRecoverySession(client, approval, deletedIds, allow), /recovery_writers_still_connected_or_authorized/);
    const disconnected = new Promise<void>(resolve => oldWriter.once("end", resolve));
    const {rows: [session]} = await oldWriter.query("select pg_backend_pid() as pid");
    assert.equal((await admin.query("select pg_terminate_backend($1, 2000) as stopped", [session.pid])).rows[0].stopped, true);
    await disconnected;
    assert.deepEqual(await savedExpiry(), controlExpiry);
    await assert.rejects(restartedWriter.connect(), {code: "42501"});

    await admin.end();
    await assert.rejects(replayOnRecoverySession(client, {...approval, fencingToken: "e".repeat(64)}, deletedIds, allow),
      /recovery_write_approval_mismatch/);
    let competed = false;
    const race = async () => {
      if (competed) return;
      competed = true;
      const contender = new pg.Client({connectionString: url.href});
      await contender.connect();
      try {
        await assert.rejects(replayOnRecoverySession(contender, approval, deletedIds, allow), /recovery_write_in_progress/);
      } finally {
        await contender.end();
      }
    };
    const commits: unknown[] = [];
    let checks = 0;
    await assert.rejects(rehearseOnRecoverySession(client, approval, deletedIds, async () => {
      if (++checks === 2) throw new Error("fixture authority lost before commit");
    }, result => commits.push(result)), /fixture authority lost before commit/);
    assert.equal(commits.length, 0);
    assert.equal((await client.query("select 1 from b2c.rooms where order_id = any($1::uuid[])", [deletedIds])).rowCount, 104);
    await assert.rejects(replayOnRecoverySession(client, approval, deletedIds, allow, 0),
      /recovery_rehearsal_fixture_mismatch/);
    await assert.rejects(rehearseOnRecoverySession(client, approval, [...deletedIds.slice(1), control], allow),
      /recovery_rehearsal_controls_invalid/);
    checks = 0;
    const {firstCommittedAtUtc, repeatCommittedAtUtc, ...counts} =
      await rehearseOnRecoverySession(client, approval, deletedIds, async () => {
        if (++checks === 3) assert.equal(commits.length, 1, "first commit evidence must precede the repeat check");
        await race();
      }, result => commits.push(result));
    assert.deepEqual(commits, [
      {stage: "first_replay", committedAtUtc: firstCommittedAtUtc, records: 104, remaining: 0, purgedRooms: 104},
      {stage: "repeat_replay", committedAtUtc: repeatCommittedAtUtc, records: 104, remaining: 0, purgedRooms: 0},
    ]);
    assert.deepEqual(counts, {records: 104, remaining: 0, purgedRooms: 104, restoredRooms: 104, repeatedPurgedRooms: 0, controlsPreserved: true});
    assert.ok(Date.parse(firstCommittedAtUtc) <= Date.parse(repeatCommittedAtUtc));
    await assert.rejects(rehearseOnRecoverySession(client, approval, deletedIds, allow),
      /recovery_rehearsal_fixture_mismatch/);
    assert.equal((await client.query("select 1 from b2c.rooms where order_id = $1", [control])).rowCount, 1);
    assert.equal((await client.query("select usd_cents from b2c.orders where id = $1", [deleted])).rows[0].usd_cents, 899);
  } finally {
    await Promise.allSettled([client.end(), oldWriter.end(), restartedWriter.end(), admin.end()]);
    const cleanup = new pg.Client({connectionString: fixture.value});
    await cleanup.connect();
    try {
      await cleanup.query("grant connect on database unstandard_b2c to public");
      await cleanup.query("delete from b2c.rooms where order_id = any($1::uuid[])", [fixtureIds]);
      await cleanup.query("delete from b2c.payment_events where order_id = $1", [deleted]);
      await cleanup.query("delete from b2c.orders where id = any($1::uuid[])", [fixtureIds]);
      await cleanup.query("drop schema if exists b2c_recovery cascade");
      await cleanup.query(`drop owned by ${role}`);
      await cleanup.query(`drop owned by ${writer}`);
      await cleanup.query(`drop role if exists ${role}, ${writer}`);
    } finally {
      await cleanup.end();
    }
  }
});
