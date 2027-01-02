#!/usr/bin/env bash
# A and B are distinct disposable GitHub-hosted VMs. No real credentials.
set -euo pipefail
umask 077
[[ $GITHUB_ACTIONS == true && $GITHUB_REPOSITORY == seonghyeonist/unstandard &&
   $GITHUB_REF == refs/heads/pivot/p7-p9-recovery && $GITHUB_SHA == "$(git rev-parse HEAD)" ]]
dir="$RUNNER_TEMP/host-pair"
run="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
previous=ca9ce5d1000b1bebb6a623afe999f98ac581703d
export B2C_ROLLBACK_ISOLATION_CONFIRM=synthetic-rehearsal
wait_peer() {
  for i in {1..90}; do
    if gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts" \
      --jq '.artifacts[].name' | grep -Fxq "$1-$run"; then return; fi
    sleep 3
  done
  echo "peer metadata timeout" >&2
  return 1
}
tunnel() {
  "$RUNNER_TEMP/cloudflared" tunnel --no-autoupdate --protocol http2 --url "http://127.0.0.1:$1" >"$dir/tunnel.log" 2>&1 &
  echo $! > "$dir/pid"
  for i in {1..45}; do
    if grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$dir/tunnel.log" | head -1 > "$dir/origin"; then return; fi
    sleep 1
  done
  echo "tunnel not ready" >&2
  return 1
}
build_image() {
  mkdir "$dir/$1"
  git -C ../.. archive "$1:apps/b2c" | (umask 022; tar -x -C "$dir/$1") || return 1
  docker build -q --iidfile "$dir/$1.id" --label "org.opencontainers.image.revision=$1" "$dir/$1" >/dev/null || return 1
  cat "$dir/$1.id"
}
request() {
  local path=$1 method=$2 dest=$3 proof origin
  origin=$(head -1 "$dir/offer")
  [[ $origin =~ ^https://[a-z0-9-]+\.trycloudflare\.com$ ]]
  proof=$(printf %s "$run$path" | ssh-keygen -q -Y sign -f "$dir/receiver" -n b2c-rehearsal | base64 -w0)
  printf 'X-Proof: %s\n' "$proof" | curl -sSf --max-time 125 --retry 3 --retry-delay 3 --retry-all-errors \
    -H @- -X "$method" -o "$dest" -w '%{response_code}' "$origin$path"
}
case "$1" in
  key)
    mkdir "$dir"
    ssh-keygen -t ed25519 -N '' -C target -q -f "$dir/receiver"
    ;;
  await-key) wait_peer receiver ;;
  await-offer) wait_peer offer ;;
  offer)
    mkdir -p "$dir"
    bash ops/verify-rollback-revisions.sh "$GITHUB_SHA" "$previous"
    new=$(build_image "$GITHUB_SHA")
    old=$(build_image "$previous")
    bash ops/rollback-image-pair.sh export "$dir/bundle" "$run" "$GITHUB_SHA" "$new" "$previous" "$old" - > "$dir/export"
    grep -Ex 'ssh-ed25519 [a-zA-Z0-9+/=]+ target' "$dir/receiver.pub" >/dev/null
    printf 'target %s\n' "$(cat "$dir/receiver.pub")" > "$dir/signers"
    gzip -1c "$dir/bundle/images.tar" | age -R "$dir/receiver.pub" -o "$dir/pair.age"
    rm "$dir/bundle/images.tar"
    docker image rm "$new" "$old" >/dev/null
    node tests/relay.mjs "$dir" "$run" >"$dir/events" 2>&1 < /dev/null &
    echo $! > "$dir/server"
    tunnel 19841
    { cat "$dir/origin"; echo "$new"; echo "$old"; sed -n 's/^archive_sha256=//p' "$dir/export"; cat /proc/sys/kernel/random/boot_id; } > "$dir/offer"
    cat "$dir/export"
    ;;
  receive)
    mapfile -t offer < "$dir/offer"
    [[ ${#offer[@]} == 5 && ${offer[4]} != "$(cat /proc/sys/kernel/random/boot_id)" ]]
    mkdir "$dir/bundle"
    [[ $(request /images GET "$dir/pair.age") == 200 ]]
    age -d -i "$dir/receiver" "$dir/pair.age" | gzip -dc > "$dir/bundle/images.tar"
    bash ops/rollback-image-pair.sh verify-load "$dir/bundle" "$run" "$GITHUB_SHA" "${offer[1]}" "$previous" "${offer[2]}" "${offer[3]}"
    rm "$dir/bundle/images.tar" "$dir/pair.age"
    docker pull -q postgres:17
    bash tests/volume-restart.sh "${offer[1]}"
    tunnel 19842
    bash tests/rollback-runtime.sh "$previous" --imported
    [[ $(request /done POST /dev/null) == 204 ]]
    ;;
  alerts)
    start=$(date +%s%3N)
    [[ $(request /replay-1 POST /dev/null) == 204 ]]
    echo "external replay acknowledged in $(( $(date +%s%3N) - start ))ms"
    [[ $(request /replay-1 POST /dev/null) == 208 ]]
    [[ $(request /config-78 POST /dev/null) == 204 ]]
    echo 'external duplicate suppressed and actual exit 78 acknowledged'
    ;;
  supervise)
    for i in {1..240}; do
      if [[ -e "$dir/done" ]]; then grep "^{" "$dir/events"; exit 0; fi
      sleep 2
    done
    exit 1
    ;;
  clean)
    for f in pid server; do
      if [[ -f "$dir/$f" ]]; then
        pid=$(cat "$dir/$f")
        [[ $pid =~ ^[1-9][0-9]+$ && $pid -gt 1 ]]
        if [[ -e /proc/$pid/cmdline ]] && grep -aqE '(cloudflared|tests/relay.mjs)' "/proc/$pid/cmdline"; then
          kill "$pid" || true
        fi
      fi
    done
    rm -rf "$dir" "$RUNNER_TEMP/cloudflared"
    ;;
  *) exit 64 ;;
esac
