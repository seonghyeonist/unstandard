import pg from "pg";

// No URI options (especially sslmode/host overrides) or implicit owner logins.
export async function openControl(uri: string, host: string, role: string) {
  const url = new URL(uri);
  if (url.protocol !== "postgresql:" || url.pathname !== "/unstandard_control" || url.search || url.hash ||
      !url.password || !url.username || url.hostname !== host || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ||
      !host.endsWith(".render.com") || (url.port && url.port !== "5432") ||
      !/^v12_(planner|approver|runner|observer|mail|gateway)$/.test(role)) throw Error("control_target_invalid");
  // Use the exact parsed fields. Do not reparse the URI with a second parser.
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(url.username)) throw Error("control_target_invalid");
  const client = new pg.Client({host, port: 5432, database: "unstandard_control", user: url.username,
    password: decodeURIComponent(url.password), ssl: {rejectUnauthorized: true, servername: host},
    connectionTimeoutMillis: 5000, statement_timeout: 8000, query_timeout: 10000});
  client.on("error", () => { void client.end().catch(() => {}); });
  try {
    await client.connect();
    await client.query("set search_path = pg_catalog");
    const tls = await client.query("select ssl from pg_stat_ssl where pid=pg_backend_pid()");
    if (tls.rows[0]?.ssl !== true || !await controlRoleAllowed(client,role)) throw Error();
    return client;
  } catch {
    await client.end().catch(() => {});
    throw Error("control_unavailable");
  }
}

// Called after mandatory certificate and TLS checks. Audit effective role
// membership AND direct or PUBLIC grants, including SECURITY DEFINER functions.
export async function controlRoleAllowed(client: pg.Client, role: string) {
  const check = await client.query(`select current_database()='unstandard_control'
      and not (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
      and not pg_has_role((select nspowner from pg_namespace where nspname='control'),'MEMBER')
      and not pg_has_role((select datdba from pg_database where datname=current_database()),'MEMBER')
      and pg_has_role($1::name,'USAGE')
      and not exists(select from pg_auth_members m where m.member=pg_roles.oid and m.admin_option)
      and not has_database_privilege(current_database(), 'CREATE,TEMP')
      and not has_schema_privilege('control', 'CREATE')
      and not exists(select from pg_class c where c.relnamespace='control'::regnamespace
        and (c.relowner=pg_roles.oid or exists(select from aclexplode(c.relacl) a where a.grantee in (pg_roles.oid,0))))
      and not exists(select from pg_proc f where f.pronamespace='control'::regnamespace
        and (f.proowner=pg_roles.oid or exists(
          select from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
          where a.grantee in (pg_roles.oid,0))))
      and not exists(select from pg_attribute col join pg_class c on c.oid=col.attrelid
        where c.relnamespace='control'::regnamespace and exists(
          select from aclexplode(col.attacl) a where a.grantee in (pg_roles.oid,0)))
      and not exists(select from pg_roles p where p.rolname<>current_user and p.rolname<>$1
        and pg_has_role(p.oid,'MEMBER')) as ok from pg_roles where rolname=current_user`, [role]);
  return check.rows[0]?.ok === true;
}

export function mailClaim(run: string, scope: string, connect: () => Promise<Pick<pg.Client,"query"|"end">>) {
  let spent = false;
  return async () => {
    if (spent) throw Error("private_mail_already_attempted");
    spent = true;
    try {
      const client = await connect();
      try {
        // One autocommit statement. A lost acknowledgement never authorizes delivery.
        const result = await client.query("select control.take_mail($1,$2) as won", [run, scope]);
        if (result.rowCount !== 1 || result.rows[0]?.won !== true) throw Error();
      } finally { await client.end(); }
    } catch { throw Error("private_mail_consumed_or_unconfirmed"); }
  };
}
