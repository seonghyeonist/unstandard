#!/usr/bin/env bash
# Run only in the pinned synthetic private PG17 image, never from a developer host.
set -euo pipefail
umask 077
[[ $# == 1 && $1 == serve && "$(id -u)" == 0 ]] || exit 78
app=/app/private-control-db
guard="$app/private-control-db.mjs"
data=/var/lib/postgresql/data/control-pg17
runtime=/run/control-db
socket="$runtime/socket"
secret="$runtime/tls"
if [[ ${CONTROL_DB_PHASE:-} == bootstrap ]]; then
  exec gosu postgres node "$guard" bootstrap
fi
node "$guard" preflight
install -d -o postgres -g postgres -m 0700 "$runtime" "$socket" "$secret"
# Provider runtime secret mounts only. No private material in PGDATA or image.
install -o postgres -g postgres -m 0600 /etc/secrets/control-db.crt "$secret/server.crt"
install -o postgres -g postgres -m 0600 /etc/secrets/control-db.key "$secret/server.key"
install -o postgres -g postgres -m 0600 /etc/secrets/control-db-ca.pem "$secret/ca.pem"
node "$guard" validate
state=$(node "$guard" prepare)
if [[ $state == fresh ]]; then
  # An intent marker now exists. Any interrupted initialization stays blocked,
  # never gets silently resumed/reinitialized, and needs independent cleanup.
  install -d -o postgres -g postgres -m 0700 "$data"
  gosu postgres initdb -D "$data" -U postgres --auth-local=peer --auth-host=reject --encoding=UTF8 --no-locale >/dev/null 2>&1
  stop_init() { gosu postgres pg_ctl -D "$data" -m fast -w -t 30 stop >/dev/null 2>&1 || true; }
  trap stop_init EXIT
  gosu postgres pg_ctl -D "$data" -w -t 30 -l "$runtime/init.log" \
    -o "-c listen_addresses='' -c unix_socket_directories=$socket -c hba_file=$app/pg_hba.local.conf -c password_encryption=scram-sha-256 -c log_statement=none -c log_min_error_statement=panic" start >/dev/null 2>&1
  psql_local() { gosu postgres psql -h "$socket" -U postgres -X -w -v ON_ERROR_STOP=1 "$@"; }
  psql_local -d postgres -c 'CREATE DATABASE unstandard_control' >/dev/null 2>&1
  psql_local -d unstandard_control -f "$app/control.sql" -f "$app/provision.sql" >/dev/null 2>&1
  [[ $(psql_local -d postgres -Atc "select count(*)=6 and bool_and(not rolcanlogin and rolpassword is null) from pg_authid where rolname in ('synthetic_planner','synthetic_approver','synthetic_runner','synthetic_observer','synthetic_mail','synthetic_gateway')") == t ]]
  gosu postgres pg_ctl -D "$data" -m fast -w -t 30 stop >/dev/null 2>&1
  trap - EXIT
  node "$guard" ready
elif [[ $state != resume ]]; then
  exit 78
fi
# The deadline stops the process; it does NOT delete infrastructure or attest
# cleanup. Independent provider retirement is required even after timeout.
remaining=$(node "$guard" remaining)
exec timeout --signal=INT --kill-after=15s "${remaining}s" gosu postgres postgres -D "$data" \
  -c listen_addresses=0.0.0.0 -c port=5432 -c ssl=on -c ssl_min_protocol_version=TLSv1.2 \
  -c "ssl_cert_file=$secret/server.crt" -c "ssl_key_file=$secret/server.key" \
  -c "hba_file=$app/pg_hba.conf" -c "unix_socket_directories=$socket" \
  -c password_encryption=scram-sha-256 -c max_connections=32 -c shared_buffers=32MB \
  -c log_statement=none -c log_min_error_statement=panic -c log_parameter_max_length=0 \
  -c log_parameter_max_length_on_error=0 -c log_connections=off -c log_disconnections=off
