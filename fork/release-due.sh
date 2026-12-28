#!/bin/bash
# Ends with 0 when a stable release of T3 Code waits to be taken over: at least two days old, not part
# of this branch yet, and nobody is working in this checkout. Made for the command of a scheduled task,
# which starts its thread only then.
set -euo pipefail

cd "$(dirname "$0")/.."
newest=$(git ls-remote --tags --refs upstream |
  sed -nE 's|.*refs/tags/(v[0-9]+\.[0-9]+\.[0-9]{1,2})$|\1|p' | sort -V | tail -n 1)
git fetch --quiet --no-tags upstream "refs/tags/$newest:refs/tags/$newest"

not_due() {
  echo "$newest: $*"
  exit 1
}
! git merge-base --is-ancestor "$newest" HEAD || not_due "already part of this branch"
hours=$((($(date +%s) - $(git log -1 --format=%ct "$newest")) / 3600))
((hours >= 48)) || not_due "$hours hours old, T3 Code may still follow up with a fix"
[ -z "$(git status --porcelain)" ] || not_due "someone is working in this checkout"
echo "$newest is due"
