#!/usr/bin/env bash
# Transfer an approved candidate/predecessor pair to an isolated rehearsal daemon.
# The download digest must come from the reviewed handoff, not the download.
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 8 ]] || die 'usage: rollback-image-pair.sh export|verify-load DIR RUN_ID CANDIDATE_SHA CANDIDATE_ID PREDECESSOR_SHA PREDECESSOR_ID EXPECTED_ARCHIVE_SHA256_OR_DASH'
mode=$1 bundle=$2 run_id=$3 candidate_sha=$4 candidate_id=$5 predecessor_sha=$6 predecessor_id=$7 expected=$8
[[ $mode == export || $mode == verify-load ]] || die 'invalid mode'
[[ $run_id =~ ^[a-z0-9][a-z0-9_-]{0,63}$ ]] || die 'invalid run ID'
for revision in "$candidate_sha" "$predecessor_sha"; do
  [[ $revision =~ ^[a-f0-9]{40}$ ]] || die 'full lowercase commit SHA required'
done
for image in "$candidate_id" "$predecessor_id"; do
  [[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || die 'full Docker image ID required'
done
[[ $candidate_sha != "$predecessor_sha" && $candidate_id != "$predecessor_id" ]] || die 'candidate and predecessor must be distinct'
[[ ${B2C_ROLLBACK_ISOLATION_CONFIRM:-} == synthetic-rehearsal ]] || die 'synthetic-only Docker daemon required'
archive="$bundle/images.tar"
verify_image() {
  local id=$1 revision=$2 observed
  observed=$(docker image inspect --format '{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")
  [[ $observed == "$id $revision" ]] || die "image identity or revision mismatch: $id"
}
archive_digest() {
  local checksum
  checksum=$(sha256sum < "$archive")
  printf '%s' "${checksum%% *}"
}
if [[ $mode == export ]]; then
  [[ $expected == - ]] || die 'export expects - in place of the not-yet-known digest'
  verify_image "$candidate_id" "$candidate_sha"
  verify_image "$predecessor_id" "$predecessor_sha"
  (umask 077; mkdir -- "$bundle"; docker image save "$candidate_id" "$predecessor_id" > "$archive")
  expected=$(archive_digest)
else
  [[ $expected =~ ^[a-f0-9]{64}$ && -f $archive && ! -L $archive ]] || die 'approved digest and regular archive required'
  # Verify and load the same snapshot, not a path that can be swapped between commands.
  # A private staging copy also confines permissions if the downloaded archive was world-readable.
  stage=$(mktemp -d)
  trap 'rm -rf -- "$stage"' EXIT
  (umask 077; cp -- "$archive" "$stage/images.tar")
  archive="$stage/images.tar"
  [[ $(archive_digest) == "$expected" ]] || die 'archive digest mismatch'
  for image in "$candidate_id" "$predecessor_id"; do
    if docker image inspect "$image" >/dev/null 2>&1; then die "image already present on destination; use a fresh isolated daemon: $image"; fi
  done
  docker image load --input "$archive" >&2
  verify_image "$candidate_id" "$candidate_sha"
  verify_image "$predecessor_id" "$predecessor_sha"
fi
printf 'run_id=%s\ncandidate=%s %s\npredecessor=%s %s\narchive_sha256=%s\nmode=%s\n' "$run_id" "$candidate_sha" "$candidate_id" "$predecessor_sha" "$predecessor_id" "$expected" "$mode"

