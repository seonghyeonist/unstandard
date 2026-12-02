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
