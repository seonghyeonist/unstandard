#!/usr/bin/env bash
# Run from apps/b2c. A changed revision label is not a changed product.
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }

[[ $# == 2 ]] || die 'usage: verify-rollback-revisions.sh CANDIDATE_SHA PREDECESSOR_SHA'
candidate=$1 predecessor=$2
for revision in "$candidate" "$predecessor"; do
  [[ $revision =~ ^[a-f0-9]{40}$ ]] || die 'full lowercase commit SHA required'
  [[ $(git cat-file -t "$revision") == commit ]] || die 'expected a commit object'
done
[[ $candidate != "$predecessor" ]] || die 'candidate and predecessor must be distinct'
git merge-base --is-ancestor "$predecessor" "$candidate" || die 'predecessor is not an ancestor of the candidate'

# Compare the complete DB tree copied by the Dockerfile, plus the migration
# entry point brought in separately by the rehearsal.
git diff --quiet "$predecessor" "$candidate" -- db/ scripts/migrate.mts   || die 'database tree or migration entry point changed'
# Require a changed blob in shipped runtime source. Exclude labels, modes,
# docs, CI, dependency metadata, and rehearsal-only files as sole evidence.
git diff --raw --no-abbrev "$predecessor" "$candidate" --   src/ server/ scripts/payment-jobs.mts scripts/sandbox-helpers.mts   | awk '$3 != $4 { found=1 } END { exit !found }'   || die 'no shipped runtime source content changed'
