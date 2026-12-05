import pg from "pg";

export type RecoveryTarget = {
  host: string;
  port: number;
  database: "unstandard_b2c";
  role: string;
  lineage: string;
  targetId: string;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function matchRecoveryUrl(connectionString: string, target: RecoveryTarget) {
  const url = new URL(connectionString);
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(target.host) ||
      /(?:^|\.)(?:localhost|local|internal|test)$/.test(target.host) ||
      !Number.isInteger(target.port) || target.port < 1 || target.port > 65535 ||
      target.database !== "unstandard_b2c" || !/^[a-z_][a-z0-9_]{0,62}$/.test(target.role) ||
      !uuid.test(target.lineage) || !uuid.test(target.targetId) ||
      !["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== target.host ||
      Number(url.port || "5432") !== target.port || url.pathname !== "/" + target.database ||
      url.username !== target.role || !url.password || url.search || url.hash) {
    throw new Error("recovery_target_url_mismatch");
  }
  return url;
}

export function verifyRecoveryTargetIdentity(rows: Record<string, unknown>[], target: RecoveryTarget) {
  const [row] = rows;
  if (rows.length !== 1 || row.database !== target.database || row.role !== target.role ||
      row.lineage !== target.lineage || row.target_id !== target.targetId ||
      row.restricted !== true || row.writable_primary !== true) {
    throw new Error("recovery_target_identity_mismatch");
  }
}

export async function verifyRecoveryConnection(client: pg.Client, approvedTarget: RecoveryTarget) {
  const {rows} = await client.query(`
      select current_database() as database, session_user as role,
        identity.lineage::text, identity.target_id::text,
        (current_user = session_user and not r.rolsuper and not r.rolbypassrls
          and not r.rolcreatedb and not r.rolcreaterole and not r.rolreplication
          and not has_table_privilege('b2c_recovery.target_identity', 'INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_any_column_privilege('b2c_recovery.target_identity', 'INSERT,UPDATE')
          and not pg_has_role(identity_table.relowner, 'MEMBER')
          and not has_schema_privilege('b2c_recovery', 'CREATE')) as restricted,
        (not pg_is_in_recovery() and current_setting('transaction_read_only') = 'off') as writable_primary
      from b2c_recovery.target_identity as identity
      join pg_roles as r on r.rolname = session_user
      join pg_class as identity_table on identity_table.oid = 'b2c_recovery.target_identity'::regclass
      where identity.singleton = true
  `);
  verifyRecoveryTargetIdentity(rows, approvedTarget);
}

export function recoveryClient(connectionString: string, approvedTarget: RecoveryTarget) {
  const url = matchRecoveryUrl(connectionString, approvedTarget);
  return new pg.Client({connectionString: url.href, ssl: {rejectUnauthorized: true},
    connectionTimeoutMillis: 5_000, statement_timeout: 5_000, options: "-c search_path=pg_catalog"});
}

export async function inspectRecoveryTarget(connectionString: string, approvedTarget: RecoveryTarget) {
  const client = recoveryClient(connectionString, approvedTarget);
  try {
    await client.connect();
    await verifyRecoveryConnection(client, approvedTarget);
  } finally {
    await client.end();
  }
}
