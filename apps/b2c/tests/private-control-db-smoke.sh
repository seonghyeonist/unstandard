#!/usr/bin/env bash
# Disposable public-CI/local Docker fixture only. Never target a provider or product DB.
set -euo pipefail
umask 077
[[ $# == 0 && -f ops/recovery/PrivateControlDb.Dockerfile && -f ops/recovery/private-control-db.sh ]]
[[ ${UNSTANDARD_PRIVATE_CONTROL_SMOKE:-} == synthetic-local-only ]]
[[ -z ${B2C_DATABASE_URL:-} && -z ${NEON_API_KEY:-} && -z ${RENDER_API_KEY:-} ]]
revision=$(git rev-parse HEAD)
[[ $revision =~ ^[a-f0-9]{40}$ ]]
run=$(openssl rand -hex 8)
service_name="unstandard-control-db-$run"
service_id="srv-fixture$run"
host="$service_name-abcd"
boot="private-control-bootstrap-$run"
active="private-control-active-$run"
image="unstandard-private-control-smoke:$run"
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/unstandard-private-db.XXXXXXXX")
mkdir "$work/state" "$work/issuer" "$work/secrets"
pg_ref=
phase=prepare
cleanup() {
  local rc=$? bad=0
  trap - EXIT INT TERM
  set +e
  if (( rc )); then printf 'private_control_db_smoke_failed phase=%s rc=%s\n' "$phase" "$rc" >&2; fi
  for name in "$boot" "$active"; do
    if docker container inspect "$name" >/dev/null 2>&1; then
      docker rm -f "$name" >/dev/null || bad=1
    fi
    docker container inspect "$name" >/dev/null 2>&1 && bad=1
  done
  if docker image inspect "$image" >/dev/null 2>&1; then
    docker image rm "$image" >/dev/null || bad=1
  fi
  docker image inspect "$image" >/dev/null 2>&1 && bad=1
  # The PG image writes uid-999/root-owned files only below this newly created
  # fixture's bind mount. Remove that subtree using a networkless helper,
  # never sudo or a broad host-volume cleanup.
  if [[ -n $pg_ref && -d $work/state ]]; then
    docker run --rm --network none --user root --entrypoint sh \
      --mount "type=bind,source=$work,target=/fixture" "$pg_ref" \
      -c 'rm -rf /fixture/state' >/dev/null 2>&1 || bad=1
  fi
  rm -rf "$work" || bad=1
  [[ ! -e $work ]] || bad=1
  if (( bad )); then echo "private_control_db_smoke_cleanup_unconfirmed" >&2; exit 1; fi
  echo "private_control_db_smoke_cleanup_confirmed"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Pull public official bases only for this synthetic test, then resolve their
# RepoDigests before build. The fixture does not approve these for deployment.
resolve_official() {
  local tag=$1 family=$2 digest
  docker pull --quiet "$tag" >/dev/null
  digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$tag" |
    grep -m1 -E "^(docker.io/library/)?$family@sha256:[a-f0-9]{64}$")
  [[ $digest =~ @(sha256:[a-f0-9]{64})$ ]]
  printf '%s@%s' "$tag" "${BASH_REMATCH[1]}"
}
phase=pull_official_bases
node_ref=$(resolve_official node:24.22.3-bookworm-slim node)
pg_ref=$(resolve_official postgres:17-bookworm postgres)
phase=build_image
# Reproduce the real remote EACCES: the source tree fetched by a private
# external runner has umask 077. Build from a minimal 0600 context, never
# depend on GitHub checkout's default 0644 mode.
mkdir -p "$work/build/ops/recovery"
for file in PrivateControlDb.Dockerfile private-control-db.mjs private-control-db.sh private-control-db.hba private-control-db-local.hba control.sql bind-outer-deadline.sql provision.sql revoke.sql; do
  install -m 0600 "ops/recovery/$file" "$work/build/ops/recovery/$file"
done
docker build --pull=false -f "$work/build/ops/recovery/PrivateControlDb.Dockerfile" \
  --build-arg APPROVED_NODE="$node_ref" --build-arg APPROVED_PG17="$pg_ref" \
  --build-arg RELEASE_SHA="$revision" -t "$image" "$work/build"
# The image must be readable as postgres while immutable source remains non-writable.
docker run --rm --network none --user postgres --entrypoint sh "$image" -ec 'for f in private-control-db.mjs pg_hba.conf pg_hba.local.conf control.sql bind-outer-deadline.sql provision.sql revoke.sql; do test -r "/app/private-control-db/$f" && test ! -w "/app/private-control-db/$f"; done'

phase=generate_dummy_certificates
# Only local generated test credentials. The CA key is outside the secret
# mount. Actual server leaf lifetime is 24h; approved pilot deadline is 23.5h.
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/issuer/ca.key" \
  -out "$work/secrets/control-db-ca.pem" -days 2 -subj "/CN=synthetic fixture CA" \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -keyout "$work/secrets/control-db.key" \
  -out "$work/issuer/leaf.csr" -subj "/CN=$host" -addext "subjectAltName=DNS:$host" >/dev/null 2>&1
openssl x509 -req -in "$work/issuer/leaf.csr" -CA "$work/secrets/control-db-ca.pem" \
  -CAkey "$work/issuer/ca.key" -set_serial 1 -days 1 -copy_extensions copy \
  -out "$work/secrets/control-db.crt" >/dev/null 2>&1
pin=$(openssl x509 -in "$work/secrets/control-db-ca.pem" -noout -fingerprint -sha256 |
  cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')
[[ $pin =~ ^[a-f0-9]{64}$ ]]
deadline=$(date -u -d '+23 hours 30 minutes' +%Y-%m-%dT%H:%M:%S.000Z)
common=(--network none --mount "type=bind,source=$work/state,target=/var/lib/postgresql/data"
  -e RENDER=true -e RENDER_SERVICE_TYPE=pserv -e "RENDER_SERVICE_ID=$service_id"
  -e "RENDER_SERVICE_NAME=$service_name" -e CONTROL_DB_CONFIRM=synthetic-control-db-v1
  -e CONTROL_DB_WORKSPACE=tea-dcm80n61egvs73dgg64g -e CONTROL_DB_ENVIRONMENT=evm-dcn0ubcipgvc73au2rn0
  -e "CONTROL_DB_RUN=$run" -e "CONTROL_DB_REVISION=$revision" -e "CONTROL_DB_DEADLINE=$deadline")
wait_cmd() {
  local name=$1; shift
  for _ in $(seq 1 45); do
    docker exec "$name" "$@" >/dev/null 2>&1 && return 0
    [[ $(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null) == true ]] || break
    sleep 1
  done
  docker logs --tail 20 "$name" >&2 || true
  return 1
}
phase=bootstrap
docker run --detach --name "$boot" "${common[@]}" -e CONTROL_DB_PHASE=bootstrap "$image" >/dev/null
wait_cmd "$boot" node -e 'const s=require("node:net").connect(5432,"127.0.0.1");s.setTimeout(500,()=>process.exit(1));s.once("connect",()=>{s.destroy();process.exit(0)});s.once("error",()=>process.exit(1))'
docker exec "$boot" sh -ec 'test ! -e /var/lib/postgresql/data/control-pg17 && test ! -e /var/lib/postgresql/data/.unstandard-control-intent'
docker stop --time 10 "$boot" >/dev/null
docker rm "$boot" >/dev/null
echo "private_control_db_bootstrap_tcp_only_confirmed"

start_active() {
  docker run --detach --name "$active" "${common[@]}" \
    --mount "type=bind,source=$work/secrets,target=/etc/secrets,readonly" \
    -e CONTROL_DB_PHASE=activate -e "CONTROL_DB_EXPECT_SERVICE_ID=$service_id" \
    -e "CONTROL_DB_HOST=$host" -e "CONTROL_DB_CA_SHA256=$pin" "$image" >/dev/null
  wait_cmd "$active" test -f /var/lib/postgresql/data/.unstandard-control-ready
  for _ in $(seq 1 45); do
    [[ $(pg -c 'show ssl' 2>/dev/null || true) == on ]] && return 0
    [[ $(docker inspect -f '{{.State.Running}}' "$active" 2>/dev/null) == true ]] || break
    sleep 1
  done
  docker logs --tail 20 "$active" >&2 || true
  return 1
}
# Shell quoting within the container is avoided for the actual SQL checks.
pg() {
  docker exec --user postgres "$active" psql -h /run/control-db/socket -U postgres -d unstandard_control \
    -X -w -v ON_ERROR_STOP=1 -Atq "$@"
}
assert_roles() {
  [[ $(pg -c "select count(*)=6 and bool_and(not rolcanlogin and rolpassword is null) from pg_authid where rolname in ('synthetic_planner','synthetic_approver','synthetic_runner','synthetic_observer','synthetic_mail','synthetic_gateway')") == t ]]
}
phase=activate_first
start_active
phase=verify_mount_permissions
[[ $(docker exec "$active" stat -c '%U:%G:%a' /var/lib/postgresql/data) == root:postgres:710 ]]
[[ $(docker exec "$active" stat -c '%U:%G:%a' /var/lib/postgresql/data/control-pg17) == postgres:postgres:700 ]]
for marker in .unstandard-control-intent .unstandard-control-ready; do
  [[ $(docker exec "$active" stat -c '%u:%a' "/var/lib/postgresql/data/$marker") == 0:600 ]]
done
phase=verify_pg_config
[[ $(pg -c "select current_setting('server_version_num')::int between 170000 and 179999 and current_setting('ssl')='on' and current_setting('listen_addresses')='0.0.0.0' and current_setting('password_encryption')='scram-sha-256' and to_regclass('control.jobs') is not null") == t ]]
[[ $(pg -c "select count(error)=0 from pg_hba_file_rules") == t ]]
assert_roles
[[ $(pg -c "select to_char(control.bound_outer_deadline() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')") == "$deadline" ]]

# The Docker network is disabled; only loopback exists. Libpq can still
# verify the exact SAN using host + hostaddr, then the strict HBA rejects
# TCP (even a verified server certificate does not authenticate the client).
expect_hba_reject() {
  local role=$1 mode=$2 output
  if output=$(docker exec --user postgres "$active" psql -X -w \
    "host=$host hostaddr=127.0.0.1 port=5432 user=$role dbname=unstandard_control sslmode=$mode sslrootcert=/run/control-db/tls/ca.pem connect_timeout=2" \
    -c 'select 1' 2>&1); then return 1; fi
  grep -q 'pg_hba.conf rejects connection' <<<"$output"
  if [[ $mode == verify-full ]]; then grep -q 'SSL encryption' <<<"$output"; fi
}
phase=verify_hba_and_tls
expect_hba_reject synthetic_planner disable
expect_hba_reject synthetic_planner verify-full
expect_hba_reject postgres verify-full
echo "private_control_db_pg17_tls_no_tcp_admin_or_plaintext_confirmed"

# Create one synthetic, unarmed reservation. No provider IDs are contacted.
# The same external identity must reopen the existing persistent ledger.
phase=reserve_synthetic_row
pg -c "select control.reserve('00000000-0000-4000-8000-000000000001', repeat('a',64)::control.digest, 'service', 'tea-dcm80n61egvs73dgg64g', '00000000-0000-4000-8000-000000000002', 'evm-dcn0ubcipgvc73au2rn0')" >/dev/null
[[ $(pg -c "select count(*)=1 and bool_and(state='RESERVED' and control.effective_retirement_deadline(reserved_at)<=control.bound_outer_deadline()-interval '2 hours') from control.jobs") == t ]]
phase=restart_same_bind_mount
docker stop --time 20 "$active" >/dev/null
docker rm "$active" >/dev/null
start_active
phase=verify_persistence
[[ $(pg -c "select count(*)=1 and bool_and(state='RESERVED' and control.effective_retirement_deadline(reserved_at)<=control.bound_outer_deadline()-interval '2 hours') from control.jobs") == t ]]
assert_roles
[[ $(pg -c "select to_char(control.bound_outer_deadline() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')") == "$deadline" ]]
echo "private_control_db_recreated_container_preserved_synthetic_ledger_confirmed"
