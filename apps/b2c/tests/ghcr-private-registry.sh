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
[[ $mode =~ ^(reserve|publish|verify|cleanup|retire|diagnostic)$ ]]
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
  # Reserve and diagnostic are API GET-only; no Docker/registry client calls.
  if [[ $mode != diagnostic && $mode != reserve ]]; then
    [[ -z $local_container ]] || docker rm -f "$local_container" >/dev/null 2>&1
    [[ -z $image ]] || docker image rm "$image:fixture" >/dev/null 2>&1
    [[ -z ${digest:-} || -z $image ]] || docker image rm "$image@$digest" >/dev/null 2>&1
    docker logout ghcr.io >/dev/null 2>&1
  fi
  rm -rf "$work"
  if [[ -e $work ]]; then echo "ghcr_local_cleanup_unconfirmed" >&2; exit 1; fi
  if (( rc )); then printf 'ghcr_fixture_failed mode=%s phase=%s rc=%s\n' "$mode" "$phase" "$rc" >&2; fi
  exit "$rc"
}
trap cleanup_local EXIT
api() {
  local method=$1 path=$2 version=2026-03-10
  if [[ $mode == diagnostic && ${3:-} == legacy ]]; then version=2022-11-28; fi
  [[ $path == /* && $path != //* && $path != *'..'* ]] || return 1
  [[ $mode != diagnostic || $method == GET ]] || return 1
  curl --silent --show-error --proto '=https' --max-time 20 \
    -o "$body" -w '%{http_code}' -X "$method" \
    -H 'Accept: application/vnd.github+json' -H "X-GitHub-Api-Version: $version" \
    -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com$path" 2>/dev/null
}
phase=identity
[[ $(api GET "/repos/$repo") == 200 ]]
jq -e --arg repo "$repo" --arg owner "$owner" --arg rid "$GITHUB_REPOSITORY_ID" --arg oid "$GITHUB_REPOSITORY_OWNER_ID" \
  '.full_name==$repo and .owner.login==$owner and (.id|tostring)==$rid and (.owner.id|tostring)==$oid and .private==false' "$body" >/dev/null
bases=("/user/packages" "/users/$owner/packages")
marker=$(jq -er '.head_commit.message' "$GITHUB_EVENT_PATH")
if [[ $mode == diagnostic ]]; then
  grep -Fxq '[b2c-ghcr-read-diagnostic]' <<<"$marker"
  run=$GITHUB_RUN_ID; attempt=$GITHUB_RUN_ATTEMPT; revision=$GITHUB_SHA
  nonce=$(openssl rand -hex 16); reserved=$(date +%s)
elif [[ $mode == retire ]]; then
  if grep -Fq '[b2c-ghcr-read-diagnostic]' <<<"$marker"; then
    echo "ghcr_diagnostic_marker_forbids_mutation" >&2; exit 1
  fi
  # Separate root-triggered recovery run if the original workflow was cancelled.
  # Exact historical run, branch and marker, then the same synthetic package checks.
  line=$(grep -E '^\[b2c-ghcr-retire\] [0-9]+ [0-9]+ [a-f0-9]{32} [a-f0-9]{40} [0-9]{10}$' <<<"$marker")
  [[ $(wc -l <<<"$line") == 1 ]]
  read -r _ run attempt nonce revision reserved <<<"$line"
  [[ $(api GET "/repos/$repo/actions/runs/$run") == 200 ]]
  jq -e --arg sha "$revision" --arg a "$attempt" \
    '.name=="B2C private GHCR synthetic fixture" and .head_sha==$sha and .head_branch=="pivot/p7-p9-recovery" and .event=="push" and .status=="completed" and (.run_attempt|tonumber)>=($a|tonumber)' "$body" >/dev/null
else
  if grep -Fq '[b2c-ghcr-read-diagnostic]' <<<"$marker"; then
    echo "ghcr_diagnostic_marker_forbids_mutation" >&2; exit 1
  fi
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
# Report only fixed endpoint roles, HTTP codes and schema categories. Never
# display package names, counts, API bodies, headers or unrelated details.
list_schema() {
  if ! jq -e 'true' "$body" >/dev/null 2>&1; then printf invalid_json
  elif ! jq -e 'type=="array"' "$body" >/dev/null 2>&1; then printf nonarray
  elif jq -e 'length==0' "$body" >/dev/null 2>&1; then printf empty_array
  elif ! jq -e 'all(.[]; type=="object" and (.visibility|type)=="string")' "$body" >/dev/null 2>&1; then printf visibility_missing
  elif ! jq -e 'all(.[]; .visibility=="private")' "$body" >/dev/null 2>&1; then printf visibility_mismatch
  elif ! jq -e 'all(.[]; (.owner|type)=="object" and (.owner.login|type)=="string")' "$body" >/dev/null 2>&1; then printf owner_missing
  elif ! jq -e --arg owner "$owner" 'all(.[]; .owner.login==$owner)' "$body" >/dev/null 2>&1; then printf owner_mismatch
  else printf valid_private_list
  fi
}
probe_status() {
  local status
  if status=$(api GET "$1") && [[ $status =~ ^[0-9]{3}$ && $status != 000 ]]; then
    printf '%s' "$status"
  else printf transport_failure
  fi
}
# Do not print provider text, account metadata or headers in public logs.
diagnose_list_failure() {
  local reason control legacy
  reason=$(jq -rs '
    if length != 1 then "unknown"
    else ([.[0].message, .[0].error, .[0].errors] | tostring | ascii_downcase) as $m |
      if $m | test("organization|org scope") then "organization"
      elif $m | test("requires authentication|credentials|must authenticate|authentication required") then "authentication"
      elif $m | test("namespace|package namespace") then "namespace"
      elif $m | test("bad request|invalid request") then "bad_request"
      elif $m | test("github app|integration|installation|server.to.server") then "app_token"
      elif $m | test("oauth|personal access token|user token|user.to.server") then "user_token"
      elif $m | test("visibility") then "visibility"
      elif $m | test("package.type") then "package_type"
      elif $m | test("permission|scope|forbidden|access denied") then "permission"
      elif $m | test("version") then "api_version"
      elif $m | test("unsupported|not supported") then "unsupported"
      else "unknown" end
    end' "$body" 2>/dev/null) || reason=unknown
  # A control request without the visibility filter never authorizes publishing.
  control=$(probe_status "$1?package_type=container&per_page=1")
  legacy=$(api GET "$1?package_type=container&visibility=private&per_page=1" legacy) || legacy=000
  [[ $legacy =~ ^[0-9]{3}$ ]] || legacy=000
  printf 'ghcr_diagnostic endpoint=%s failure=%s unfiltered_http=%s legacy_http=%s\n' "$2" "$reason" "$control" "$legacy"
}
absence_preflight() {
  local base endpoint exact list schema read_available=0 invalid=0 existing=0
  for base in "${bases[@]}"; do
    if [[ $base == /user/packages ]]; then endpoint=authenticated_user; else endpoint=named_owner; fi
    exact=$(probe_status "$base/container/$name")
    printf 'ghcr_read_probe endpoint=%s operation=exact_http status=%s\n' "$endpoint" "$exact"
    case $exact in
      200) existing=1;;
      403|404) :;;
      *) invalid=1;;
    esac
    # In diagnostic mode inspect both list endpoints regardless of exact
    # status. Reservation/publish retain the original exact-404 gating.
    if [[ $mode == diagnostic || $exact == 404 ]]; then
      list=$(probe_status "$base?package_type=container&visibility=private&per_page=1")
      if [[ $mode == diagnostic && $list == 400 ]]; then
        diagnose_list_failure "$base" "$endpoint"
      fi
      schema=not_applicable
      if [[ $list == 200 ]]; then
        schema=$(list_schema)
        if [[ $schema == empty_array || $schema == valid_private_list ]]; then
          [[ $exact != 404 ]] || read_available=1
        elif [[ $exact == 404 ]]; then invalid=1; fi
      elif [[ $list != 403 && $list != 404 && $exact == 404 ]]; then invalid=1
      fi
      printf 'ghcr_read_probe endpoint=%s operation=private_list_http status=%s schema=%s\n' "$endpoint" "$list" "$schema"
    fi
  done
  if [[ $existing == 1 ]]; then
    echo "ghcr_preexisting_package_refused" >&2
    return 1
  fi
  if [[ $invalid == 1 ]]; then
    echo "ghcr_read_capability_blocked reason=unexpected_status_or_schema" >&2
    return 1
  fi
  if [[ $read_available != 1 ]]; then
    echo "ghcr_read_capability_blocked reason=no_verified_private_list" >&2
    return 1
  fi
  echo "ghcr_read_capability_preflight_confirmed"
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
if [[ $mode == diagnostic ]]; then
  phase=read_diagnostic
  if absence_preflight; then
    echo "ghcr_read_diagnostic_completed result=preflight_eligible_no_publish"
  else
    echo "ghcr_read_diagnostic_completed result=blocked_no_publish"
  fi
  exit 0
fi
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
