#!/usr/bin/env bash
# CI only. No registry push, published port, persistent artifact or provider credentials.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == seonghyeonist/unstandard ]]
[[ $GITHUB_SHA == "$(git rev-parse HEAD)" && $GITHUB_RUN_ID =~ ^[0-9]+$ ]]
[[ $# == 1 || ( $# == 2 && $2 == --imported ) ]] || { echo 'a reviewed predecessor commit is required' >&2; exit 1; }
previous=$1
bash ops/verify-rollback-revisions.sh "$GITHUB_SHA" "$previous"
root=$(mktemp -d)
prefix=b2c-pair-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
label="unstandard.rollback=$prefix"
network=
database=
app=
observer=
worker=
candidate=
prior=
cleanup() {
  local status=$? id
  trap - EXIT
  set +e
  for id in "$observer" "$worker" "$app" "$database"; do
    if [[ -n "$id" ]]; then docker rm -fv "$id" >/dev/null || status=1; fi
  done
  if [[ -n "$network" ]]; then docker network rm "$network" >/dev/null || status=1; fi
  for id in "$candidate" "$prior"; do
    if [[ -n "$id" ]] && docker image inspect "$id" >/dev/null 2>&1; then
      docker image rm "$id" >/dev/null || status=1
    fi
  done
  if [[ -f "$root/volumes.start" ]]; then
    docker ps -aq --filter "label=$label" >"$root/containers.left" || status=1
    docker network ls -q --filter "label=$label" >"$root/networks.left" || status=1
    docker volume ls -q | LC_ALL=C sort >"$root/volumes.end" || status=1
    LC_ALL=C comm -13 "$root/volumes.start" "$root/volumes.end" >"$root/volumes.left" || status=1
    for id in containers networks volumes; do
      [[ ! -s "$root/$id.left" ]] || status=1
    done
    if [[ $status == 0 ]]; then echo "rollback remaining containers=0 networks=0 new_volumes=0"; fi
  fi
  rm -rf -- "$root" || status=1
  echo "rollback CI cleanup finished, status=$status"
  exit "$status"
}
trap cleanup EXIT
build() {
  local sha=$1
  mkdir "$root/$sha"
  # Keep the enclosing workspace and export private. Only tracked build inputs
  # need checkout permissions so the image can start as its unprivileged user.
  git -C ../.. archive "$sha:apps/b2c" | (umask 022; tar -x -C "$root/$sha") || return 1
  [[ -s "$root/$sha/Dockerfile" && -s "$root/$sha/scripts/migrate.mts" ]] || return 1
  docker build --quiet --iidfile "$root/$sha.id" \
    --label "org.opencontainers.image.revision=$sha" "$root/$sha" >/dev/null || return 1
  cat "$root/$sha.id"
}
remote=false
origin=https://rollback.example.test
if [[ ${2:-} == --imported ]]; then
  remote=true
  dir="$RUNNER_TEMP/host-pair"
  mapfile -t pair < "$dir/offer"
  candidate=${pair[1]}
  prior=${pair[2]}
  origin=$(cat "$dir/origin")
  [[ $origin =~ ^https://[a-z0-9-]+\.trycloudflare\.com$ ]]
  mkdir -p "$root/$GITHUB_SHA/scripts"
  cp scripts/migrate.mts "$root/$GITHUB_SHA/scripts/"
  chmod 644 "$root/$GITHUB_SHA/scripts/migrate.mts"
else
  candidate=$(build "$GITHUB_SHA")
  prior=$(build "$previous")
  export B2C_ROLLBACK_ISOLATION_CONFIRM=synthetic-rehearsal
  args=("$root/bundle" "$GITHUB_RUN_ID" "$GITHUB_SHA" "$candidate" "$previous" "$prior")
  bash ops/rollback-image-pair.sh export "${args[@]}" - > "$root/export"
  digest=$(sed -n 's/^archive_sha256=//p' "$root/export")
  docker image rm "$candidate" "$prior" >/dev/null
  bash ops/rollback-image-pair.sh verify-load "${args[@]}" "$digest"
fi

# Observe the isolated runner without removing any unrelated volumes.
docker volume ls -q | LC_ALL=C sort >"$root/volumes.start"
network=$(docker network create --internal --label "$label" "$prefix")
database=$(docker run --pull=never -d --label "$label" --network "$network" --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=b2c_runner -e POSTGRES_PASSWORD=local-fixture-only -e POSTGRES_DB=unstandard_b2c postgres:17)
for i in {1..40}; do
  if docker exec "$database" pg_isready -q -h 127.0.0.1 -U b2c_runner -d unstandard_b2c; then break; fi
  sleep 1
done
docker exec "$database" pg_isready -q -h 127.0.0.1 -U b2c_runner -d unstandard_b2c
shared=(--pull=never --label "$label" --network "container:$database" -e B2C_DATABASE_URL=postgresql://b2c_runner:local-fixture-only@127.0.0.1/unstandard_b2c)
docker run --rm "${shared[@]}" -e B2C_MIGRATE_CONFIRM=local-b2c \
  -v "$root/$GITHUB_SHA/scripts/migrate.mts:/app/scripts/migrate.mts:ro" "$candidate" node scripts/migrate.mts
access=$(openssl rand -hex 32)
shared+=(-e B2C_AI_ENABLED=false -e B2C_ORIGIN="$origin" -e B2C_PAYMENT_MODE=sandbox
  -e B2C_SANDBOX_CHECKOUT_PAUSED=true -e B2C_POLAR_ACCESS_TOKEN=polar_oat_fixture
  -e B2C_POLAR_WEBHOOK_SECRET=synthetic-fixture-webhook-secret
  -e B2C_PAYMENT_TOKEN_KEY="$(openssl rand -hex 32)" -e B2C_SANDBOX_ACCESS_KEY="$access"
  -e B2C_POLAR_ORGANIZATION_ID=11111111-1111-4111-8111-111111111111)
product=(-e B2C_POLAR_PRODUCT_ID=22222222-2222-4222-8222-222222222222)
start_app() {
  local image=$1 revision=$2
  app=$(docker run -d "${shared[@]}" "${product[@]}" -e "B2C_REVISION=$revision" "$image")
  [[ $(docker inspect --format '{{.Image}}' "$app") == "$image" ]]
  if $remote; then
    local ip
    ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$database")
    PROBE_KEY="$access" timeout 75 node tests/remote-readiness.mjs "$ip" "$origin" "$revision" "$root/https-$app"
    test -f "$root/https-$app"
  fi
  printf 'runtime %s image %s revision %s\n' "$app" "$image" "$revision"
}
stop_clean() {
  docker stop -t "$2" "$1" >/dev/null
  [[ $(docker inspect --format '{{.State.ExitCode}}' "$1") == 0 ]]
  docker rm -v "$1" >/dev/null
}
await_phase() {
  for i in {1..45}; do
    if docker logs "$observer" 2>&1 | grep -Fxq "$1"; then echo "$1"; return; fi
    [[ $(docker inspect --format '{{.State.Running}}' "$observer") == true ]] || break
    sleep 1
  done
  echo "failed at $1" >&2
  docker logs "$observer" 2>&1 | grep '^probe failed: [a-z_-]*$' >&2 || true
  return 1
}
# The healthy watcher must never pick up the synthetic buyer's jobs.
start_worker() {
  worker=$(docker run -d "${shared[@]}" -e B2C_POLAR_PRODUCT_ID=33333333-3333-4333-8333-333333333333 \
    --tmpfs /sink:mode=0700,uid=1000,gid=1000 -e B2C_LOCAL_MAIL_SINK=/sink \
    -e B2C_SANDBOX_WRITE_CONFIRM=reconcile-b2c-sandbox "$candidate" node scripts/payment-jobs.mts --watch)
}
ticks() {
  for i in $(seq 1 "$2"); do
    [[ $(docker inspect --format '{{.State.Running}}' "$worker") == true ]]
    docker logs --timestamps "$worker" >"$root/ticks" 2>"$root/errors"
    [[ ! -s "$root/errors" ]] || { echo "worker emitted diagnostics" >&2; return 1; }
    if [[ $(grep -c '"status":"PASS"' "$root/ticks") -ge $1 ]]; then
      printf 'worker %s healthy UTC ticks\n' "$worker"
      awk '/"status":"PASS"/ {print $1}' "$root/ticks"
      return
    fi
    sleep 1
  done
  return 1
}
start_app "$candidate" "$GITHUB_SHA"
observer=$(docker run -d "${shared[@]}" "${product[@]}" -e "CURRENT=$GITHUB_SHA" -e "PRIOR=$previous" \
  -v "$PWD/tests/rollback-observer.mjs:/app/observer.mjs:ro" "$candidate" node observer.mjs)
await_phase seeded
start_worker
ticks 3 155
if $remote; then
  started=$(docker inspect -f '{{.State.StartedAt}}' "$worker")
  docker restart -t 115 "$worker" >/dev/null
  [[ $(docker inspect -f '{{.State.StartedAt}}' "$worker") != "$started" ]]
  ticks 4 25
  echo "Docker supervisor restart observed"
  # Validate a terminal config failure in a separate one-shot worker.
  code=0
  timeout 30 docker run --rm --restart=no "${shared[@]}" "${product[@]}" "$candidate" \
    node scripts/payment-jobs.mts --watch >"$root/blocked" 2>&1 || code=$?
  [[ $code == 78 ]]
  grep -Fq '"alert":"payment_worker_failed","failures":1,"exit":78' "$root/blocked"
  bash tests/two-host.sh alerts
else
  first=$worker
  stop_clean "$worker" 115
  worker=
  start_worker
  [[ $first != "$worker" ]]
  ticks 1 25
fi
stop_clean "$worker" 115
worker=
docker exec "$observer" touch /tmp/check-after-worker
await_phase resumed
stop_clean "$app" 12
app=
start_app "$prior" "$previous"
await_phase predecessor
stop_clean "$app" 12
app=
start_app "$candidate" "$GITHUB_SHA"
await_phase restored
[[ $(docker wait "$observer") == 0 ]]
stop_clean "$app" 12
app=
