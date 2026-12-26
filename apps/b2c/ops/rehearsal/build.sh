#!/usr/bin/env bash
# Build only, no publication. Base images must already be present and approved.
set -euo pipefail
[[ $# == 4 && ${B2C_ROLLBACK_ISOLATION_CONFIRM:-} == synthetic-rehearsal ]]
bash ops/verify-rollback-revisions.sh "$1" "$3"
[[ $2 != "$4" ]]
build() {
  local revision=$1 image=$2
  [[ $image =~ ^[a-z0-9.-]+/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$ ]]
  [[ $(docker image inspect --format '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "linux/amd64 $revision" ]]
  docker build --platform linux/amd64 --pull=false --build-arg APPROVED_PRODUCT="$image" \
    --build-arg PRODUCT_SHA="$revision" --label "org.opencontainers.image.revision=$revision" \
    --tag "b2c-isolated:$revision" ops/rehearsal
}
build "$1" "$2"
build "$3" "$4"
