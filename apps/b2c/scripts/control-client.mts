import pg from "pg";
import {X509Certificate} from "node:crypto";
import {lookup} from "node:dns/promises";
import {readFileSync} from "node:fs";
import {isIPv4} from "node:net";
import {checkServerIdentity, type PeerCertificate} from "node:tls";

const privateMode = "render-private-ca-v1";
const privateCaFile = "/etc/secrets/control-ca.pem";
const privateHost = /^unstandard-control-db-[0-9a-f]{8,32}-[a-z0-9]{4,12}$/;
const digest = /^[0-9a-f]{64}$/;
type PrivateTrust = {mode: typeof privateMode; caFile: string; caSha256: string};
type Address = {address: string; family: number};

export function controlTrustFromEnv(env: NodeJS.ProcessEnv, prefix = "CONTROL_"): PrivateTrust | undefined {
  const mode = env[prefix + "TLS_MODE"];
  const ca = env[prefix + "TLS_CA_FILE"];
  const fingerprint = env[prefix + "TLS_CA_SHA256"];
  if (mode === undefined && ca === undefined && fingerprint === undefined) return undefined;
  // Never infer private mode from the hostname, trust a CA from the server, or
  // silently fall back to external-system trust when private config is incomplete.
  if (mode !== privateMode || ca !== privateCaFile || !digest.test(fingerprint ?? "") ||
      env.RENDER !== "true" || !/^(srv|crn)-[a-z0-9]+$/.test(env.RENDER_SERVICE_ID ?? "") ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error("control_private_trust_invalid");
  return {mode, caFile: ca, caSha256: fingerprint!};
}

function rfc1918(address: string) {
  if (!isIPv4(address)) return false;
  const [a,b] = address.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// The short, provider-assigned host and CA fingerprint are independently copied
// from the reviewed pilot manifest. The file contains exactly one PUBLIC root CA.
// Resolve once, reject non-private/mixed DNS, then dial that IP with the original
// hostname as SNI and exact DNS SAN check. No DNS re-resolution or TOFU.
export async function privateControlEndpoint(host: string, trust: PrivateTrust,
    resolve: (host: string) => Promise<Address[]> = name => lookup(name, {all: true}),
    read: (file: string) => string = file => readFileSync(file, "utf8"),
    now = Date.now()) {
  if (!privateHost.test(host) || host.length > 63 || trust.mode !== privateMode ||
      trust.caFile !== privateCaFile || !digest.test(trust.caSha256))
    throw Error("control_private_trust_invalid");
  const pem = read(trust.caFile).trim();
  if (pem.length > 8192 || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem))
    throw Error("control_private_ca_invalid");
  const ca = new X509Certificate(pem);
  if (!ca.ca || !ca.checkIssued(ca) || !ca.verify(ca.publicKey) ||
      !(ca.validFromDate.getTime() <= now && now < ca.validToDate.getTime()) ||
      ca.fingerprint256.replaceAll(":", "").toLowerCase() !== trust.caSha256)
    throw Error("control_private_ca_invalid");
  const addresses = await resolve(host);
  if (!addresses.length || addresses.some(a => a.family !== 4 || !rfc1918(a.address)) ||
      new Set(addresses.map(a => a.address)).size !== 1) throw Error("control_private_dns_invalid");
  return {
    host: addresses[0].address,
    ssl: {
      ca: pem,
      rejectUnauthorized: true,
      servername: host,
      checkServerIdentity: (_servername: string, cert: PeerCertificate) => {
        // Node's normal validation also permits CN fallback/wildcards; the
        // synthetic certificate must explicitly contain this exact DNS SAN.
        if (!cert.subjectaltname?.split(", ").includes("DNS:" + host))
          return Error("control_private_certificate_identity");
        return checkServerIdentity(host, cert);
      },
    },
  };
}

// No URI options (especially sslmode/host overrides) or implicit owner logins.
export async function openControl(uri: string, host: string, role: string, trust?: PrivateTrust) {
  let url: URL;
  try { url = new URL(uri); } catch { throw Error("control_target_invalid"); }
  if (url.protocol !== "postgresql:" || url.pathname !== "/unstandard_control" || url.search || url.hash ||
      !url.password || !url.username || url.hostname !== host ||
      (!trust && (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || !host.endsWith(".render.com"))) ||
      (url.port && url.port !== "5432") ||
      !/^v12_(planner|approver|runner|observer|mail|gateway)$/.test(role)) throw Error("control_target_invalid");
  // Use the exact parsed fields. Do not reparse the URI with a second parser.
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(url.username)) throw Error("control_target_invalid");
  const endpoint = trust ? await privateControlEndpoint(host, trust) : {
    host, ssl: {rejectUnauthorized: true, servername: host},
  };
  const client = new pg.Client({...endpoint, port: 5432, database: "unstandard_control", user: url.username,
    password: decodeURIComponent(url.password),
    connectionTimeoutMillis: 5000, statement_timeout: 8000, query_timeout: 10000});
  client.on("error", () => { void client.end().catch(() => {}); });
  try {
    await client.connect();
    await client.query("set search_path = pg_catalog");
    const tls = await client.query("select ssl from pg_stat_ssl where pid=pg_backend_pid()");
    if (tls.rows[0]?.ssl !== true || !await controlRoleAllowed(client,role)) throw Error();
    // All remote control connections, including the previously supported
    // external certified endpoint, now require the immutable boot policy.
    // An unbound disposable loopback CI schema must never be used remotely.
    const bound = await client.query(`select control.bound_outer_deadline()>clock_timestamp()
      and control.bound_outer_deadline()<=clock_timestamp()+interval '24 hours' as ok`);
    if (bound.rows[0]?.ok !== true) throw Error();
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
