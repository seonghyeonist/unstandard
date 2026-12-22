#!/usr/bin/env bash
# Synthetic container test only. No provider keys, network, or actual mail.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && $1 =~ ^sha256:[0-9a-f]{64}$ ]]
root=$(mktemp -d /dev/shm/b2c-probe.XXXXXXXX)
run=$(cat /proc/sys/kernel/random/uuid)
vol=
a=
b=
cleanup() {
  local status=$?
  trap - EXIT
  for id in "$a" "$b"; do
    if [[ -n $id ]]; then docker rm -fv "$id" >/dev/null || status=1; fi
  done
  if [[ -n $vol ]]; then docker volume rm "$vol" >/dev/null || status=1; fi
  rm -rf "$root" || status=1
  echo "probe cleanup=$status"
  exit "$status"
}
trap cleanup EXIT
vol=$(docker volume create)
opts=(--network none --read-only --user 0:0 --cap-drop ALL --security-opt no-new-privileges
  --mount "type=volume,src=$vol,dst=/slot,volume-nocopy"
  -v "$PWD/scripts/verify-private-runner.mts:/app/scripts/verify-private-runner.mts:ro"
  -v "$PWD/scripts/private-recovery-mail.mts:/app/scripts/private-recovery-mail.mts:ro"
  -v "$PWD/tests/volume-probe.mjs:/app/probe.mjs:ro")
openssl rand -hex 32 | tr -d '\n' > "$root/dummy"
chmod 0444 "$root/dummy"  # Owner-only tmpfs parent, readable inside a capability-free container.
hash=$(sha256sum < "$root/dummy")
a=$(docker create "${opts[@]}" -v "$root/dummy:/dummy:ro" -e "B2C_PROBE_EXPECT_DUMMY_SHA256=${hash%% *}" "$1" node probe.mjs seed "$run")
check() {
  [[ $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/slot"}}{{.Name}}{{end}}{{end}}' "$1") == "$vol" ]]
  docker start -a "$1" >"$root/result"
  [[ $(docker inspect -f '{{.State.ExitCode}}' "$1") == 0 ]]
  [[ $(jq -er .sessionHash "$root/result") == "$(printf %s "${1:0:12}" | sha256sum | cut -d' ' -f1)" ]]
  cat "$root/result"
}
check "$a"
marker=$(jq -er .marker "$root/result")
seed=$(jq -er .sessionHash "$root/result")
first=$a
docker rm -v "$a" >/dev/null
a=
rm "$root/dummy"
[[ ! -e "$root/dummy" ]]
b=$(docker create "${opts[@]}" -e "B2C_PROBE_EXPECT_MARKER=$marker" -e "B2C_PROBE_EXPECT_SEED_SHA256=$seed" "$1" node probe.mjs verify "$run")
[[ $b != "$first" ]]
check "$b"
echo 'PASS: two containers, same volume, dummy removed, second reservation refused'
