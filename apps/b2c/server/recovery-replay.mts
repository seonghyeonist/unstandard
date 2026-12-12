import {createHash} from "node:crypto";
import {inArray} from "drizzle-orm";
import {drizzle} from "drizzle-orm/node-postgres";
import type pg from "pg";
import * as schema from "../db/schema.mts";
import {attestNeonRecoveryTarget} from "./recovery-neon.mts";
import {prepareRecovery, type RecoveryPreflight} from "./recovery-preflight.mts";
import {recoveryClient, verifyRecoveryConnection} from "./recovery-target.mts";
import {eraseRelationships, verifyRelationshipReplay} from "./relationship-retention.mts";

type ReplayApproval = Omit<RecoveryPreflight, "connectionString" | "neonApiKey" | "operatorToken" | "ledgerKey"> & {
  revision: string;
  migration: string;
  fencingToken: string;
};

export function recoveryApprovalHash(input: ReplayApproval) {
  const {target, checkpoint} = input;
  return createHash("sha256").update(JSON.stringify([
    input.authority, target.organizationId, target.projectId, target.branchId,
    target.parentBranchId, target.endpointId, target.host, target.port, target.database,
    target.role, target.lineage, target.targetId, checkpoint.generation, checkpoint.sha256,
    checkpoint.receiptHash, checkpoint.records, input.operationId, input.fencingToken,
    input.revision, input.migration,
    ...(target.rehearsal ? [target.rehearsal.restorePointUtc, target.rehearsal.firstDeletionUtc,
      target.rehearsal.activeOrderId, target.rehearsal.settlementOrderId] : []),
  ])).digest("hex");
}

async function verifyWriteFence(client: pg.Client, approval: ReplayApproval) {
  await verifyRecoveryConnection(client, approval.target);
  await client.query("select pg_stat_clear_snapshot()");
  const {rows: [state]} = await client.query(`
    select exists (
      select 1 from b2c_recovery.replay_approval
      where singleton and approval_hash = $1 and expires_at > clock_timestamp()
    ) and not has_table_privilege('b2c_recovery.replay_approval', 'INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_any_column_privilege('b2c_recovery.replay_approval', 'INSERT,UPDATE')
      and not pg_has_role((select relowner from pg_class
        where oid = 'b2c_recovery.replay_approval'::regclass), 'MEMBER')
      and not has_table_privilege('b2c.orders', 'INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_any_column_privilege('b2c.orders', 'INSERT,UPDATE')
      and not has_table_privilege('b2c.payment_events', 'INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_any_column_privilege('b2c.payment_events', 'INSERT,UPDATE') as approved,
    not exists (
      select 1 from pg_roles
      where rolcanlogin and not rolsuper and rolname <> session_user
        and has_database_privilege(oid, current_database(), 'CONNECT')
    ) and not exists (
      select 1 from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid()
    ) and not exists (select 1 from pg_prepared_xacts where database = current_database()) as isolated,
    (select hash from b2c_migration.__drizzle_migrations order by created_at desc, id desc limit 1) as migration
  `, [recoveryApprovalHash(approval)]);
  if (state?.approved !== true || state.migration !== approval.migration) {
    throw new Error("recovery_write_approval_mismatch");
  }
  if (state.isolated !== true) throw new Error("recovery_writers_still_connected_or_authorized");
}

export async function replayOnRecoverySession(
  client: pg.Client, approval: ReplayApproval, orderIds: string[], checkAuthority: () => Promise<void>,
  expectedRooms?: number,
) {
  const ids = [...orderIds].sort();
  if (ids.length !== approval.checkpoint.records ||
      ids.some((id, i) => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || id === ids[i - 1])) {
    throw new Error("recovery_replay_invalid_records");
  }
  return drizzle(client, {schema}).transaction(async (tx) => {
    await client.query("set local idle_in_transaction_session_timeout = '30s'");
    await client.query("set local lock_timeout = '2s'");
    const {rows: [lock]} = await client.query("select pg_try_advisory_xact_lock(1848910, 481) as held");
    if (!lock.held) throw new Error("recovery_write_in_progress");
    await verifyWriteFence(client, approval);
    await checkAuthority();
    await verifyWriteFence(client, approval);
    if (expectedRooms !== undefined) {
      const present = ids.length ? await tx.$count(schema.rooms, inArray(schema.rooms.orderId, ids)) : 0;
      if (present !== expectedRooms) throw new Error("recovery_rehearsal_fixture_mismatch");
    }
    const scan = () => {
      let offset = 0;
      return verifyRelationshipReplay(tx, {list: (_, limit) => {
        const batch = ids.slice(offset, offset + limit);
        offset += batch.length;
        return batch;
      }});
    };
    if (expectedRooms === 0 && (await scan()).remaining !== 0) {
      throw new Error("recovery_rehearsal_repeat_would_change_data");
    }
    const now = new Date();
    let purgedRooms = 0;
    let offset = 0;
    for (; offset < ids.length; offset += 100) {
      purgedRooms += await eraseRelationships(tx, ids.slice(offset, offset + 100), now);
    }
    if (expectedRooms !== undefined && purgedRooms !== expectedRooms) {
      throw new Error("recovery_rehearsal_replay_mismatch");
    }
    const verified = await scan();
    if (verified.remaining || verified.records !== ids.length) throw new Error("recovery_replay_verification_failed");
    await checkAuthority();
    await verifyWriteFence(client, approval);
    return {...verified, purgedRooms};
  });
}

type CommitEvidence = {
  stage: "first_replay" | "repeat_replay";
  committedAtUtc: string;
  records: number;
  remaining: number;
  purgedRooms: number;
};

function commitEvidence(stage: CommitEvidence["stage"],
  {records, remaining, purgedRooms}: Pick<CommitEvidence, "records" | "remaining" | "purgedRooms">,
): CommitEvidence {
  return {stage, committedAtUtc: new Date().toISOString(), records, remaining, purgedRooms};
}

// Acquire the authority only once. The repeat proof gets a fresh transaction
// and rechecks the same durable grant through the same pinned client.
export async function rehearseOnRecoverySession(
  client: pg.Client, approval: ReplayApproval, orderIds: string[], checkAuthority: () => Promise<void>,
  onCommit?: (evidence: CommitEvidence) => void,
) {
  const restoredRooms = approval.checkpoint.records;
  if (!restoredRooms) throw new Error("recovery_rehearsal_fixture_mismatch");
  const controls = approval.target.rehearsal;
  if (!controls || orderIds.includes(controls.activeOrderId) || !orderIds.includes(controls.settlementOrderId)) {
    throw new Error("recovery_rehearsal_controls_invalid");
  }
  let baseline: string | undefined;
  const checkControlsAndAuthority = async () => {
    await checkAuthority();
    const {rows} = await client.query<{snapshot: string}>(`
      select jsonb_build_array(to_jsonb(r), to_jsonb(a), to_jsonb(s),
        (select jsonb_agg(to_jsonb(e) order by e.event_id) from b2c.payment_events e where e.order_id = s.id)
      )::text as snapshot
      from b2c.rooms r join b2c.orders a on a.id = r.order_id cross join b2c.orders s
      where a.id = $1 and r.revoked_at is null and r.expires_at > clock_timestamp()
        and a.state = 'paid' and a.payment_mode = 'synthetic'
        and s.id = $2 and s.state = 'paid' and s.payment_mode = 'synthetic'
        and exists (select 1 from b2c.payment_events e where e.order_id = s.id and e.provider_tx = s.provider_tx)
    `, [controls.activeOrderId, controls.settlementOrderId]);
    if (rows.length !== 1 || (baseline !== undefined && rows[0].snapshot !== baseline)) {
      throw new Error("recovery_rehearsal_controls_mismatch");
    }
    baseline = rows[0].snapshot;
  };
  const replay = await replayOnRecoverySession(client, approval, orderIds, checkControlsAndAuthority, restoredRooms);
  const first = commitEvidence("first_replay", replay);
  onCommit?.(first);
  const repeated = await replayOnRecoverySession(client, approval, orderIds, checkControlsAndAuthority, 0);
  const repeat = commitEvidence("repeat_replay", repeated);
  onCommit?.(repeat);
  return {...replay, restoredRooms, controlsPreserved: true, firstCommittedAtUtc: first.committedAtUtc,
    repeatedPurgedRooms: repeated.purgedRooms, repeatCommittedAtUtc: repeat.committedAtUtc};
}

export async function replayNeonRecovery(
  input: RecoveryPreflight & Pick<ReplayApproval, "revision" | "migration" | "fencingToken">,
  executingRevision: string,
  rehearsal = false,
  onCommit?: (evidence: CommitEvidence) => void,
) {
  if (!/^[0-9a-f]{40}$/.test(executingRevision) || input.revision !== executingRevision ||
      !/^[0-9a-f]{64}$/.test(input.migration) || !/^[0-9a-f]{64}$/.test(input.fencingToken)) {
    throw new Error("recovery_revision_or_fence_invalid");
  }
  if (rehearsal && input.checkpoint.records !== 104) throw new Error("recovery_rehearsal_fixture_mismatch");
  const approved = {...input, target: {...input.target,
    rehearsal: input.target.rehearsal && {...input.target.rehearsal}}, checkpoint: {...input.checkpoint},
    ledgerKey: Buffer.from(input.ledgerKey)};
  const client = recoveryClient(approved.connectionString, approved.target);
  client.on("error", () => console.error("recovery_connection_lost"));
  try {
    const replayStartedAtUtc = new Date().toISOString();
    const replay = await prepareRecovery(approved, {fetch, inspectRecoveryTarget: async () => {
      await client.connect();
      await verifyRecoveryConnection(client, approved.target);
    }}, rehearsal, true);
    const preflightCompletedAtUtc = new Date().toISOString();
    async function authority(path: "/check" | "/transition", fields: {phase: string; expectedPhase?: string}) {
      const response = await fetch(new URL(path, approved.authority), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: {authorization: "Bearer " + approved.operatorToken, "content-type": "application/json"},
        body: JSON.stringify({operationId: replay.operationId, lineage: approved.target.lineage,
          generation: approved.checkpoint.generation, sha256: approved.checkpoint.sha256,
          receiptHash: approved.checkpoint.receiptHash, ...fields}),
      });
      if (response.status !== 200) {
        throw new Error(path === "/check" ? "recovery_authority_fence_lost" : "recovery_authority_transition_refused");
      }
      const state = await response.json();
      if (state.generation !== approved.checkpoint.generation || state.phase !== fields.phase) {
        throw new Error("recovery_authority_state_mismatch");
      }
    }
    // Atomic transition admits a single runner, even if several read the same grant.
    await authority("/transition", {expectedPhase: "restoring", phase: "replaying"});
    const checkAuthority = async () => {
      await attestNeonRecoveryTarget(approved.target, approved.neonApiKey, fetch, rehearsal);
      await authority("/check", {phase: "replaying"});
    };
    const result = rehearsal ? await rehearseOnRecoverySession(client, approved, replay.orderIds, checkAuthority, onCommit)
      : await replayOnRecoverySession(client, approved, replay.orderIds, checkAuthority);
    if (!rehearsal) onCommit?.(commitEvidence("first_replay", result));
    // A failed or ambiguous transition leaves quarantine and ownership to the operator.
    await authority("/transition", {expectedPhase: "replaying", phase: "verifying"});
    return rehearsal ? {...result, restorePointUtc: approved.target.rehearsal!.restorePointUtc,
      replayStartedAtUtc, preflightCompletedAtUtc} : result;
  } finally {
    await client.end();
  }
}
