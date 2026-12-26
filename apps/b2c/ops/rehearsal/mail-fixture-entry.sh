#!/usr/bin/env bash
# This image is a synthetic-only web fixture, not production. No actual send at startup.
set +x
set -Eeuo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ "$(id -un)" == postgres && "$(id -u)" != 0 ]] || fail "mail_fixture_user_invalid"
[[ "${B2C_PRIVATE_RECOVERY_PORT:-}" != 5432 && "${PORT:-}" != 5432 ]] ||
  fail "mail_fixture_port_conflict"
node --input-type=module -e '
import {readFileSync} from "node:fs";
import {mailFixtureTarget} from "./ops/rehearsal/mail-fixture-ingress.mjs";
mailFixtureTarget(process.env,readFileSync("/app/revision","utf8"));
' >/dev/null 2>&1 || fail "mail_fixture_preflight_failed"
pgdir=$(mktemp -d /tmp/unstandard-mail-pg17.XXXXXXXX) || fail "mail_fixture_pg_directory_failed"
edge_pid=
cleanup() {
  if [[ -n $edge_pid ]]; then
    kill -TERM "$edge_pid" 2>/dev/null || :
    wait "$edge_pid" 2>/dev/null || :
  fi
  # Never address any other database or directory.
  pg_ctl -D "$pgdir" -m immediate -w -t 10 stop >/dev/null 2>&1 || :
  [[ $pgdir =~ ^/tmp/unstandard-mail-pg17\.[a-zA-Z0-9]{8}$ ]] && rm -rf -- "$pgdir"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
initdb -D "$pgdir" -U postgres --encoding=UTF8 --locale=C --auth-host=trust --auth-local=trust >/dev/null 2>&1 ||
  fail "mail_fixture_pg_init_failed"
pg_ctl -D "$pgdir" -l /dev/null -w -t 25 start -o "-c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories=$pgdir -c shared_buffers=16MB -c max_connections=16 -c work_mem=2MB -c maintenance_work_mem=16MB -c log_statement=none -c log_min_error_statement=panic" >/dev/null 2>&1 ||
  fail "mail_fixture_pg_start_failed"
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGDATABASE PGOPTIONS PGPASSFILE PGPASSWORD
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres
createdb -h 127.0.0.1 -p 5432 -U postgres unstandard_b2c >/dev/null 2>&1 || fail "mail_fixture_pg_target_failed"
[[ $(psql -X -h 127.0.0.1 -p 5432 -U postgres -d unstandard_b2c -Atc "select current_setting('server_version_num')::int/10000=17 and inet_server_addr()='127.0.0.1'::inet" 2>/dev/null) == t ]] ||
  fail "mail_fixture_pg_identity_failed"
B2C_MIGRATE_CONFIRM=local-b2c node scripts/migrate.mts >/dev/null 2>&1 ||
  fail "mail_fixture_migration_failed"
[[ $(psql -X -h 127.0.0.1 -p 5432 -U postgres -d unstandard_b2c -Atc "select count(*) from b2c.orders" 2>/dev/null) == 0 ]] ||
  fail "mail_fixture_not_empty"
# The edge exposes only the isolated fixture and health revision. The app
# handler itself is created solely when the owner starts the private Shell.
node ops/rehearsal/mail-fixture-ingress.mjs &
edge_pid=$!
printf '%s\n' 'mail_fixture_pg17_migrated_no_mail_attempted'
# Abort when either the server or loopback DB is lost. External overseer
# still retires the entire provider service and all keys / ancillary assets.
while kill -0 "$edge_pid" 2>/dev/null; do
  pg_isready -q -h 127.0.0.1 -p 5432 -d unstandard_b2c || fail "mail_fixture_pg_lost"
  sleep 2
done
wait "$edge_pid"
