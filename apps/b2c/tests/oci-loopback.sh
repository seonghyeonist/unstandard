#!/usr/bin/env bash
# Ephemeral loopback test only. Never accept an external registry or credential.
set -euo pipefail
set +x
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_AUTH_CONFIG
work=$(mktemp -d "$RUNNER_TEMP/oci-test.XXXXXXXX")
export DOCKER_CONFIG="$work/client"
mkdir "$DOCKER_CONFIG" "$work/auth"
server=oci-test-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
ref=127.0.0.1:5119/fixture:synthetic
owned=0
cleanup() {
  local failed=0
  if (( owned )); then docker rm -fv "$server" >/dev/null || failed=1; fi
  if [[ -n ${digest:-} ]]; then docker image rm -f "$digest" >/dev/null 2>&1 || :; fi
  docker image rm -f "$ref" >/dev/null 2>&1 || :
  rm -rf "$work"
  [[ ! -e $work && $failed == 0 ]] || return 1
  docker ps -a --format '{{.Names}}' > "$RUNNER_TEMP/oci-inventory"
  if grep -Fxq "$server" "$RUNNER_TEMP/oci-inventory"; then return 1; fi
  rm -f "$RUNNER_TEMP/oci-inventory"
  echo 'registry container and temporary client files removed'
}
trap cleanup EXIT
make_auth() {
  printf '%s' "$1" | php -r 'echo "fixture:",password_hash(stream_get_contents(STDIN), PASSWORD_BCRYPT),"\n";' > "$work/auth/users"
  chmod 644 "$work/auth/users"
}
ready() {
  for i in {1..30}; do
    if [[ $(curl --noproxy '*' -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:5119/v2/ || :) == 401 ]]; then return 0; fi
    sleep 1
  done
  return 1
}
password=$(openssl rand -hex 32)
make_auth "$password"
docker run -d --name "$server" -p 127.0.0.1:5119:5000 \
  -v "$work/auth:/auth:ro" -e REGISTRY_AUTH=htpasswd \
  -e REGISTRY_AUTH_HTPASSWD_REALM=fixture -e REGISTRY_AUTH_HTPASSWD_PATH=/auth/users \
  registry:3@sha256:95c869e56b878d8b286aaac5ae39772c9ce0bb4fbfff740ab105ed4e3495f78e >/dev/null
owned=1
ready
echo 'anonymous GET rejected 401'
printf '%s' "$password" | docker login 127.0.0.1:5119 -u fixture --password-stdin >/dev/null
# Only the repository's public, secret-free product build on loopback.
[[ $GITHUB_SHA == "$(git rev-parse HEAD)" ]]
docker build -qt "$ref" --label "org.opencontainers.image.revision=$GITHUB_SHA" apps/b2c
before=$(docker image inspect "$ref" --format '{{.Id}}')
docker push "$ref"
digest=$(docker image inspect "$ref" --format '{{index .RepoDigests 0}}')
[[ $digest =~ ^127\.0\.0\.1:5119/fixture@sha256:[0-9a-f]{64}$ ]]
docker image rm "$ref" >/dev/null
docker logout 127.0.0.1:5119 >/dev/null
export DOCKER_CONFIG="$work/reader"
mkdir "$DOCKER_CONFIG"
make_auth "$(openssl rand -hex 32)"
docker restart "$server" >/dev/null
ready
if printf '%s' "$password" | docker login 127.0.0.1:5119 -u fixture --password-stdin >"$work/revoked-login" 2>&1; then exit 1; fi
grep -Eiq 'unauthorized|authentication required|401|denied' "$work/revoked-login"
unset password
reader=$(openssl rand -hex 32)
make_auth "$reader"
docker restart "$server" >/dev/null
ready
printf '%s' "$reader" | docker login 127.0.0.1:5119 -u fixture --password-stdin >/dev/null
unset reader
docker pull "$digest"
[[ $(docker image inspect "$digest" --format '{{.Id}}') == "$before" ]]
docker run --rm --network none "$digest" sh -ec 'test ! -e ops && test ! -e .env && test "$(id -u)" != 0 && node --check server/start.mts'
echo 'publisher revoked, fresh login and product digest pull verified'
docker image rm "$digest" >/dev/null
make_auth "$(openssl rand -hex 32)"
docker restart "$server" >/dev/null
ready
if docker pull "$digest" >"$work/negative" 2>&1; then exit 1; fi
grep -Eiq 'unauthorized|authentication required|401|no basic auth|denied' "$work/negative"
echo 'rotated credential rejected'
cd "$RUNNER_TEMP"
trap - EXIT
cleanup
