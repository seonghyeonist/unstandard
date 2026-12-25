#!/usr/bin/env bash
# Run only in the pinned synthetic private PG17 image, never from a developer host.
set -Eeuo pipefail
umask 077
phase=entry
failure_log=
# Static phase/category only; never print commands, provider secret files, SQL
# output, or raw initialization logs. The fresh cluster has no assigned logins.
failed() {
  local rc=$1 category=unclassified
  if [[ -n $failure_log && -f $failure_log ]]; then
    if grep -qi 'permission denied' "$failure_log"; then category=permission_denied
    elif grep -qi 'invalid authentication method' "$failure_log"; then category=auth_method
    elif grep -qi 'could not bind\|address already in use' "$failure_log"; then category=bind_failed
    elif grep -qi 'could not load.*certificate\|private key' "$failure_log"; then category=tls_file
    elif grep -qi 'syntax error' "$failure_log"; then category=sql_or_config_syntax
    fi
  fi
  printf 'private_control_db_failed phase=%s category=%s rc=%s\n' "$phase" "$category" "$rc" >&2
}
trap 'failed "$?"' ERR
[[ $# == 1 && $1 == serve && "$(id -u)" == 0 ]] || { failed 78; exit 78; }
app=/app/private-control-db
guard="$app/private-control-db.mjs"
mount=/var/lib/postgresql/data
data="$mount/control-pg17"
runtime=/run/control-db
socket="$runtime/socket"
secret="$runtime/tls"
if [[ ${CONTROL_DB_PHASE:-} == bootstrap ]]; then
  exec gosu postgres node "$guard" bootstrap
fi
phase=preflight
node "$guard" preflight
phase=runtime_dirs
install -d -o postgres -g postgres -m 0700 "$runtime" "$socket" "$secret"
phase=copy_tls
# Provider runtime secret mounts only. No private material in PGDATA or image.
install -o postgres -g postgres -m 0600 /etc/secrets/control-db.crt "$secret/server.crt"
install -o postgres -g postgres -m 0600 /etc/secrets/control-db.key "$secret/server.key"
install -o postgres -g postgres -m 0600 /etc/secrets/control-db-ca.pem "$secret/ca.pem"
phase=validate_tls_and_mount
node "$guard" validate
phase=classify_disk
state=$(node "$guard" prepare)
# Only after prepare has verified this exact mount and its run marker/contents.
# A fresh bind-mount parent can be mode 0700 and owned by the host runner.
# PGDATA's own postgres ownership is insufficient without traversal permission.
phase=verified_mount_permissions
[[ $state == fresh || $state == resume ]] || { failed 78; exit 78; }
[[ $mount == /var/lib/postgresql/data && -d $mount && ! -L $mount ]] || { failed 78; exit 78; }
chown root:postgres "$mount"
chmod 0710 "$mount"
[[ $(stat -c '%U:%G:%a' "$mount") == root:postgres:710 ]]
gosu postgres test -x "$mount"
if [[ $state == fresh ]]; then
  # An intent marker now exists. Any interrupted initialization stays blocked.
  phase=initdb
  failure_log="$runtime/initdb.log"
  install -d -o postgres -g postgres -m 0700 "$data"
  gosu postgres initdb -D "$data" -U postgres --auth-local=peer --auth-host=reject --encoding=UTF8 --no-locale >"$failure_log" 2>&1
fi
# Both fresh and resumed disks must verify the immutable SQL deadline before
# opening any network listener. A legacy, missing, changed or corrupt policy
# never falls back to the generic loopback CI behavior.
stop_init() { gosu postgres pg_ctl -D "$data" -m fast -w -t 30 stop >/dev/null 2>&1 || true; }
trap stop_init EXIT
phase=local_start
failure_log="$runtime/init.log"
gosu postgres pg_ctl -D "$data" -w -t 30 -l "$runtime/init.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$socket -c hba_file=$app/pg_hba.local.conf -c password_encryption=scram-sha-256 -c log_statement=none -c log_min_error_statement=panic" start >/dev/null 2>&1
psql_local() { gosu postgres psql -h "$socket" -U postgres -X -w -v ON_ERROR_STOP=1 "$@"; }
if [[ $state == fresh ]]; then
  phase=create_db
  failure_log="$runtime/create-db.log"
  psql_local -d postgres -c 'CREATE DATABASE unstandard_control' >"$failure_log" 2>&1
  phase=provision_roles_and_bind_deadline
  failure_log="$runtime/provision.log"
  psql_local -d unstandard_control -v "outer_deadline=$CONTROL_DB_DEADLINE" \
    -f "$app/control.sql" -f "$app/bind-outer-deadline.sql" -f "$app/provision.sql" >"$failure_log" 2>&1
  phase=verify_nologin
  failure_log="$runtime/roles.log"
  [[ $(psql_local -d postgres -Atc "select count(*)=6 and bool_and(not rolcanlogin and rolpassword is null) from pg_authid where rolname in ('synthetic_planner','synthetic_approver','synthetic_runner','synthetic_observer','synthetic_mail','synthetic_gateway')" 2>"$failure_log") == t ]]
fi
phase=verify_outer_deadline
failure_log="$runtime/outer-deadline.log"
# Compare canonical UTC milliseconds against the externally pinned disk identity.
bound=$(psql_local -d unstandard_control -Atc 'select to_char(control.bound_outer_deadline() at time zone '\''UTC'\'','\''YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'\'')' 2>"$failure_log")
[[ "$bound" == "$CONTROL_DB_DEADLINE" ]]
unset bound
phase=local_stop
failure_log="$runtime/init.log"
gosu postgres pg_ctl -D "$data" -m fast -w -t 30 stop >/dev/null 2>&1
trap - EXIT
if [[ $state == fresh ]]; then
  phase=mark_ready
  failure_log=
  node "$guard" ready
fi
# The deadline stops the process; it does NOT delete infrastructure or attest
# cleanup. Independent provider retirement is required even after timeout.
phase=remaining
failure_log=
remaining=$(node "$guard" remaining)
phase=postgres_start
printf 'private_control_db_starting_postgres\n' >&2
exec timeout --signal=INT --kill-after=15s "${remaining}s" gosu postgres postgres -D "$data" \
  -c listen_addresses=0.0.0.0 -c port=5432 -c ssl=on -c ssl_min_protocol_version=TLSv1.2 \
  -c "ssl_cert_file=$secret/server.crt" -c "ssl_key_file=$secret/server.key" \
  -c "hba_file=$app/pg_hba.conf" -c "unix_socket_directories=$socket" \
  -c password_encryption=scram-sha-256 -c max_connections=32 -c shared_buffers=32MB \
  -c log_statement=none -c log_min_error_statement=panic -c log_parameter_max_length=0 \
  -c log_parameter_max_length_on_error=0 -c log_connections=off -c log_disconnections=off
