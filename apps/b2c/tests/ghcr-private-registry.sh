#!/usr/bin/env bash
# One harmless GHCR package, no product image, PAT, Render credential or real data.
set -euo pipefail
umask 077
owner=seonghyeonist
repo=seonghyeonist/unstandard
branch=refs/heads/pivot/p7-p9-recovery
[[ $# == 1 && ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == "$repo" &&
   ${GITHUB_REF:-} == "$branch" && ${GITHUB_EVENT_NAME:-} == push &&
   ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ && ${GITHUB_REPOSITORY_ID:-} =~ ^[0-9]+$ &&
   ${GITHUB_REPOSITORY_OWNER_ID:-} =~ ^[0-9]+$ && -n ${GH_TOKEN:-} ]]
mode=$1
[[ $mode =~ ^(reserve|publish|verify|cleanup|retire)$ ]]
phase=prepare
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/ghcr-synthetic.XXXXXXXX")
export DOCKER_CONFIG="$work/docker"
mkdir "$DOCKER_CONFIG"
body="$work/body"
image=
local_container=
cleanup_local() {
  local rc=$?
  trap - EXIT
  set +e
  [[ -z $local_container ]] || docker rm -f "$local_container" >/dev/null 2>&1
  [[ -z $image ]] || docker image rm "$image:fixture" >/dev/null 2>&1
  [[ -z ${digest:-} || -z $image ]] || docker image rm "$image@$digest" >/dev/null 2>&1
  docker logout ghcr.io >/dev/null 2>&1
  rm -rf "$work"
  if [[ -e $work ]]; then echo "ghcr_local_cleanup_unconfirmed" >&2; exit 1; fi
  if (( rc )); then printf 'ghcr_fixture_failed mode=%s phase=%s rc=%s\n' "$mode" "$phase" "$rc" >&2; fi
  exit "$rc"
}
trap cleanup_local EXIT
api() {
  local method=$1 path=$2
  [[ $path == /* && $path != //* && $path != *'..'* ]]
  curl --silent --show-error --proto '=https' --max-time 20 \
    -o "$body" -w '%{http_code}' -X "$method" \
    -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2026-03-10' \
    -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com$path"
}
phase=identity
[[ $(api GET "/repos/$repo") == 200 ]]
jq -e --arg repo "$repo" --arg owner "$owner" --arg rid "$GITHUB_REPOSITORY_ID" --arg oid "$GITHUB_REPOSITORY_OWNER_ID" \
  '.full_name==$repo and .owner.login==$owner and (.id|tostring)==$rid and (.owner.id|tostring)==$oid and .private==false' "$body" >/dev/null
bases=("/user/packages" "/users/$owner/packages")
marker=$(jq -er '.head_commit.message' "$GITHUB_EVENT_PATH")
if [[ $mode == retire ]]; then
  # Separate root-triggered recovery run if the original workflow was cancelled.
  # Exact historical run, branch and marker, then the same synthetic package checks.
  line=$(grep -E '^\[b2c-ghcr-retire\] [0-9]+ [0-9]+ [a-f0-9]{32} [a-f0-9]{40} [0-9]{10}$' <<<"$marker")
  [[ $(wc -l <<<"$line") == 1 ]]
  read -r _ run attempt nonce revision reserved <<<"$line"
  [[ $(api GET "/repos/$repo/actions/runs/$run") == 200 ]]
  jq -e --arg sha "$revision" --arg a "$attempt" \
    '.name=="B2C private GHCR synthetic fixture" and .head_sha==$sha and .head_branch=="pivot/p7-p9-recovery" and .event=="push" and .status=="completed" and (.run_attempt|tonumber)>=($a|tonumber)' "$body" >/dev/null
else
  grep -Fxq '[b2c-ghcr-fixture]' <<<"$marker"
  run=$GITHUB_RUN_ID; attempt=$GITHUB_RUN_ATTEMPT; revision=$GITHUB_SHA
  if [[ $mode == reserve ]]; then
    nonce=$(openssl rand -hex 16); reserved=$(date +%s)
  else nonce=${FIXTURE_NONCE:-}; reserved=${FIXTURE_RESERVED:-}; fi
fi
[[ $run =~ ^[0-9]+$ && $attempt =~ ^[0-9]+$ && $nonce =~ ^[a-f0-9]{32}$ && $revision =~ ^[a-f0-9]{40}$ && $reserved =~ ^[0-9]{10}$ ]]
name="unstandard-synthetic-registry-$run-$attempt-$nonce"
image="ghcr.io/$owner/$name"
[[ $name =~ ^unstandard-synthetic-registry-[0-9]+-[0-9]+-[a-f0-9]{32}$ && ${#name} -lt 128 ]]
age=$(( $(date +%s)-reserved ))
[[ $age -ge -5 && $age -le 86400 ]]
if [[ $mode == reserve || $mode == publish ]]; then [[ $age -le 300 ]]; fi
expected_digest=${FIXTURE_DIGEST:-}
[[ -z $expected_digest || $expected_digest =~ ^sha256:[a-f0-9]{64}$ ]]

# GET 404 is meaningful only with a responsive authenticated package listing
# on the same endpoint; we never print or retain unrelated package metadata.
# A new random namespace plus two exact lookups avoids existing package edits.
absence_preflight() {
  local base status read_available=0
  for base in "${bases[@]}"; do
    status=$(api GET "$base/container/$name")
    case $status in
      200) echo "ghcr_preexisting_package_refused" >&2; return 1;;
      404)
        status=$(api GET "$base?package_type=container&visibility=private&per_page=1")
        if [[ $status == 200 ]]; then
          jq -e --arg owner "$owner" 'type=="array" and all(.[]; .visibility=="private" and .owner.login==$owner)' "$body" >/dev/null
          read_available=1
        elif [[ $status != 403 && $status != 404 ]]; then return 1; fi;;
      403) :;;
      *) return 1;;
    esac
  done
  [[ $read_available == 1 ]]
}
# Find a positive authenticated exact metadata response. A 404 on a path
# that doesn't support private user packages is not proof of deletion.
load_package() {
  local base status
  found_base=
  for base in "${bases[@]}"; do
    status=$(api GET "$base/container/$name")
    if [[ $status == 200 ]]; then
      found_base=$base
      cp "$body" "$work/package.json" || return 1
      return 0
    fi
    [[ $status == 403 || $status == 404 ]] || return 1
  done
  return 1
}
check_package() {
  load_package || return 1
  local created
  jq -e --arg owner "$owner" --arg repo "$repo" --arg name "$name" --arg rid "$GITHUB_REPOSITORY_ID" --arg oid "$GITHUB_REPOSITORY_OWNER_ID" \
    '.name==$name and .package_type=="container" and .owner.login==$owner and (.owner.id|tostring)==$oid and
     .repository.full_name==$repo and (.repository.id|tostring)==$rid and .version_count==1 and
     (.visibility=="private" or .visibility=="public") and (.id|type)=="number"' "$work/package.json" >/dev/null || return 1
  package_id=$(jq -er '.id' "$work/package.json") || return 1
  visibility=$(jq -er '.visibility' "$work/package.json") || return 1
  created=$(date -d "$(jq -er '.created_at' "$work/package.json")" +%s) || return 1
  [[ $created -ge $((reserved-5)) && $created -le $((reserved+900)) ]] || return 1
  [[ $(api GET "$found_base/container/$name/versions?per_page=2") == 200 ]] || return 1
  jq -e 'type=="array" and length==1 and .[0].metadata.package_type=="container" and .[0].metadata.container.tags==["fixture"]' "$body" >/dev/null || return 1
  digest=$(jq -er '.[0].name' "$body") || return 1
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ && ( -z $expected_digest || $digest == "$expected_digest" ) ]] || return 1
}
login() {
  printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin >/dev/null
}
marker_content() {
  printf 'UNSTANDARD_SYNTHETIC_GHCR_V1\nname=%s\nrevision=%s\nreserved=%s\n' "$name" "$revision" "$reserved"
}
check_image() {
  docker pull "$image@$digest" >/dev/null
  docker image inspect "$image@$digest" --format '{{json .RepoDigests}}' |
    jq -e --arg ref "$image@$digest" 'index($ref)!=null' >/dev/null
  docker image inspect "$image@$digest" --format '{{json .Config.Labels}}' |
    jq -e --arg name "$name" --arg rev "$revision" --arg reserved "$reserved" \
      '."org.opencontainers.image.source"=="https://github.com/seonghyeonist/unstandard" and
       ."org.opencontainers.image.revision"==$rev and ."io.unstandard.synthetic-name"==$name and
       ."io.unstandard.synthetic-reserved"==$reserved' >/dev/null
  local_container=$(docker create --network none "$image@$digest" /not-executed)
  docker cp "$local_container:/marker.txt" "$work/actual.txt"
  marker_content > "$work/expected.txt"
  cmp -s "$work/expected.txt" "$work/actual.txt"
  docker rm "$local_container" >/dev/null
  local_container=
}
if [[ $mode == reserve ]]; then
  phase=reservation
  absence_preflight
  printf 'nonce=%s\nreserved=%s\n' "$nonce" "$reserved" >> "$GITHUB_OUTPUT"
  printf 'ghcr_reserved name=%s revision=%s reserved=%s\n' "$name" "$revision" "$reserved"
  exit 0
fi
if [[ $mode == publish ]]; then
  phase=absence_before_publish
  absence_preflight
  phase=build_scratch
  mkdir "$work/context"
  marker_content > "$work/context/marker.txt"
  printf 'FROM scratch\nCOPY marker.txt /marker.txt\n' > "$work/context/Dockerfile"
  docker build --platform linux/amd64 --provenance=false --sbom=false --network none --pull=false --no-cache -t "$image:fixture" \
    --label org.opencontainers.image.source=https://github.com/seonghyeonist/unstandard \
    --label "org.opencontainers.image.revision=$revision" --label "io.unstandard.synthetic-name=$name" \
    --label "io.unstandard.synthetic-reserved=$reserved" "$work/context" >/dev/null
  phase=publish
  login
  printf 'armed=true\n' >> "$GITHUB_OUTPUT"
  # One push only. A lost response is handled by the independent cleanup job.
  docker push "$image:fixture" >"$work/push.txt" 2>&1
  digest=$(sed -nE 's/^.*digest: (sha256:[a-f0-9]{64}) size: [0-9]+.*$/\1/p' "$work/push.txt" | sort -u)
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
  printf 'digest=%s\n' "$digest" >> "$GITHUB_OUTPUT"
  printf 'ghcr_publish_response name=%s digest=%s\n' "$name" "$digest"
  exit 0
fi

phase=provider_metadata
# Publication could succeed despite a lost response. Independently discover
# the exact one-version package; never DELETE on a missing or ambiguous GET.
observed=0
for _ in $(seq 1 10); do
  if check_package; then observed=1; break; fi
  sleep 2
done
if [[ $observed != 1 ]]; then
  echo "ghcr_metadata_unconfirmed_no_delete" >&2
  exit 1
fi
phase=authenticated_pull
login
check_image
printf 'ghcr_identity_observed name=%s id=%s visibility=%s digest=%s\n' "$name" "$package_id" "$visibility" "$digest"
if [[ $mode == verify ]]; then
  [[ $visibility == private && -n $expected_digest ]]
  phase=anonymous_denial
  mkdir "$work/anonymous"
  if DOCKER_CONFIG="$work/anonymous" docker manifest inspect "$image@$digest" >"$work/anon.out" 2>"$work/anon.err"; then
    echo "ghcr_anonymous_access_not_denied" >&2; exit 1
  fi
  grep -qiE 'denied|unauthorized|authentication required|manifest unknown|name unknown|not found' "$work/anon.err"
  echo "ghcr_private_registry_read_and_anonymous_denial_confirmed"
  exit 0
fi

phase=cleanup_recheck
# Cleanup role uses its own short-lived GITHUB_TOKEN. Recheck identity/version
# just before one exact DELETE. No production package or generic list/delete.
old_id=$package_id; old_digest=$digest
check_package
[[ $package_id == "$old_id" && $digest == "$old_digest" ]]
delete_path="$found_base/container/$name"
phase=delete_exact
status=$(api DELETE "$delete_path")
[[ $status == 204 ]]
phase=verify_absent
absent=0
for _ in $(seq 1 10); do
  sleep 2
  status=$(api GET "$delete_path")
  if [[ $status == 404 ]]; then
    absent=$((absent+1)); [[ $absent -ge 2 ]] && break
  elif [[ $status == 200 ]]; then absent=0
  else exit 1
  fi
done
[[ $absent -ge 2 ]]
# Registry may retain a short cache; require actual access denial/absence too.
registry_absent=0
for _ in $(seq 1 10); do
  if ! docker manifest inspect "$image@$digest" >"$work/retire.out" 2>"$work/retire.err"; then
    if grep -qiE 'denied|unauthorized|authentication required|manifest unknown|name unknown|not found' "$work/retire.err"; then
      registry_absent=1; break
    fi
  fi
  sleep 2
done
[[ $registry_absent == 1 ]]
printf 'ghcr_exact_package_deleted_and_access_absent name=%s id=%s digest=%s\n' "$name" "$old_id" "$old_digest"
echo "ghcr_soft_delete_recoverability_not_hard_erasure"
