#!/usr/bin/env bash
# Disposable GitHub-hosted runners only. The ledger brokers fixed requests.
# No runner-controlled SQL, endpoints, artifact downloads or application secrets.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $RUNNER_OS == Linux && $GITHUB_WORKFLOW == "B2C V13 synthetic ledger" ]]
base="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
prefix="v13-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
boot=$(sha256sum /proc/sys/kernel/random/boot_id | cut -d' ' -f1)
signal() {
  printf 'synthetic request only\n' >v13-signal.txt
  echo "SIGNAL=$prefix-$1-$boot" >>"$GITHUB_ENV"
}
read_signals() {
  names=$(gh api "$base/artifacts?per_page=100" | jq -er '
    if .total_count > 100 then error("incomplete inventory")
    else [.artifacts[] | select(.expired == false) | .name] | join("\n") end')
}
unique() {
  local matches
  matches=$(grep -E "^$prefix-$1-" <<<"$names" || :)
  [[ -n $matches ]] || return 1
  [[ $matches =~ ^$prefix-$1-([0-9a-f]{64})$ ]] || exit 1
  found=${BASH_REMATCH[1]}
}
wait_for() {
  until "$@"; do
    (( SECONDS < 225 )) || exit 1
    sleep 4
  done
}
requests() {
  read_signals || exit 1
  unique A || return 1
  a=$found
  unique B || return 1
  b=$found
  [[ $a != "$b" && $a != "$boot" && $b != "$boot" ]] || exit 1
}
completed() {
  gh api "$base/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" |
    jq -e '[.jobs[] | select(.name=="v13-A") | .conclusion] == ["success"]' >/dev/null
}
race_signal() {
  read_signals || exit 1
  unique race
}
retry_signal() {
  requests || return 1
  unique race || return 1
  [[ $found == "$boot" ]] || exit 1
  unique retry || return 1
  [[ $found == "$b" ]] || exit 1
}
sql() {
  docker exec -i v13-pg psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d unstandard_control "$@"
}
ready() {
  [[ $(docker exec v13-pg cat /proc/1/comm) == postgres ]] && sql -c 'select 1' >/dev/null
}
blocked() {
  [[ $(sql -c "select count(*) from pg_stat_activity where application_name='v13_B' and wait_event_type='Lock'") == 1 ]]
}
run=00000000-0000-4000-8000-000000000013
scope=$(printf '%s' "$prefix" | sha256sum | cut -d' ' -f1)
claim="set session authorization synthetic_mail; select control.take_mail('$run','$scope');"
case "$1" in
  A) [[ $V13_DUMMY == local-only ]]; signal A ;;
  B) [[ ! -v V13_DUMMY ]]; signal B ;;
  wait-A) [[ ! -v V13_DUMMY ]]; wait_for race_signal ;;
  wait-B) wait_for completed; [[ ! -v V13_DUMMY ]]; signal retry ;;
  race)
    docker run -d --name v13-pg --network none -e POSTGRES_HOST_AUTH_METHOD=trust \
      -e POSTGRES_DB=unstandard_control postgres:17 >/dev/null
    wait_for ready
    sql <"$(dirname "$0")/control.sql"
    sql <"$(dirname "$0")/provision.sql"
    [[ $(sql -c "select count(*) from pg_roles where rolname like 'synthetic_%' and not rolcanlogin") == 6 ]]
    wait_for requests
    sql <<SQL
set role v12_planner;
select control.reserve('$run','$scope','service','tea-abcdefghij','$run','evm-abcdefghij');
set role v12_approver;
select control.arm('$run','$scope','$scope');
set role v12_planner;
select control.bind_target('$run','$scope','$run','srv-abcdefghij',clock_timestamp(),0);
SQL
    # Force overlap. A holds the write until B is observed waiting on its lock.
    tmp=$(mktemp -d)
    mkfifo "$tmp/in"
    sql <"$tmp/in" >"$tmp/a" &
    pid_a=$!
    exec 3>"$tmp/in"
    echo "begin; $claim" >&3
    until [[ $(sql -c "select count(*) from pg_stat_activity where state='idle in transaction'") == 1 ]]; do
      (( SECONDS < 230 )) || exit 1
      sleep 1
    done
    sql -c "set application_name='v13_B'; $claim" 3>&- >"$tmp/b" &
    pid_b=$!
    wait_for blocked
    echo 'commit;' >&3
    exec 3>&-
    wait "$pid_a"
    wait "$pid_b"
    [[ $(cat "$tmp/a") == t && $(cat "$tmp/b") == f ]]
    echo 'Three distinct boot digests. Broker observed B blocked on A. A committed, B denied.'
    signal race ;;
  retry)
    wait_for retry_signal
    completed
    [[ $(sql -c "$claim") == f ]]
    [[ $(sql -c 'select count(*) from control.attempts') == 1 ]]
    sql <"$(dirname "$0")/revoke.sql"
    [[ $(sql -c "select count(*) from pg_roles where rolname='synthetic_mail' and not rolcanlogin and not pg_has_role(oid,'v12_mail','MEMBER') and not has_database_privilege(oid,current_database(),'CONNECT')") == 1 ]]
    echo 'PG17 restricted role initialization and withdrawal confirmed.'
    echo 'B denied after A job completed. Exactly one ledger reservation.' ;;
  *) exit 1 ;;
esac
