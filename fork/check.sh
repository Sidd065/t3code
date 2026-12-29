#!/bin/bash
# Checks this branch before it is pushed, in about 4 minutes. T3 Code has tested its own release;
# this looks at what differs from it, and at every story about threads, accounts and restarts.
#   fork/check.sh [upstream commit for a sync between stable releases]
#
# COMPANION_KEYS   private-words.txt: a commit that contains one of its lines fails  (~/.config/agent-companion)
set -euo pipefail

cd "$(dirname "$0")/.."
words=${COMPANION_KEYS:-$HOME/.config/agent-companion}/private-words.txt
# v0.1.18 is T3 Code's, v0.1.18100 is ours.
base=$(git tag --merged HEAD | grep -E '^v[0-9]+\.[0-9]+\.[0-9]{1,2}$' | sort -V | tail -n 1)
if [ -n "${1:-}" ]; then
  git merge-base --is-ancestor "$base" "$1"
  git merge-base --is-ancestor "$1" HEAD
  base=$(git rev-parse --verify "$1^{commit}")
fi
logs=$(mktemp -d)
jobs=()

check() {
  local name=$1
  shift
  if "$@" > "$logs/$name.log" 2>&1; then
    echo "$name: good"
  else
    echo "$name: FAILED, the end of $logs/$name.log:"
    tail -n 40 "$logs/$name.log"
    return 1
  fi
}

private_things() {
  local added=$logs/added.txt
  [ -s "$words" ] || { echo "$words is missing" && return 1; }
  git diff "$base" HEAD | grep '^+' > "$added"
  git log --format=%B "$base..HEAD" >> "$added"
  ! grep -niF -f <(grep . "$words") "$added" &&
    ! grep -nE 'gh[pousr]_[A-Za-z0-9]{20}|AIza[A-Za-z0-9_-]{30}|sk-(ant|or|proj)-[A-Za-z0-9-]{20}|eyJ[A-Za-z0-9_-]{40}|BEGIN [A-Z ]*PRIVATE KEY' "$added"
}

# Guests may write to servers of one's own, and a service that Pi learned since would pass for one.
services_of_pi() {
  local list=packages/shared/src/fork/shares.ts pi services name missing=
  pi=$(readlink -f "$(command -v pi)")
  # Pi is one program, or a package whose code lies beside its start file.
  case $pi in *.js) pi=$(dirname "$pi") ;; esac
  services=$(LC_ALL=C grep -rhaoE 'provider: ?"[a-z][a-z0-9-]+"' "$pi" | cut -d '"' -f 2 | sort -u)
  grep -qx anthropic <<< "$services" || { echo "Pi's services cannot be read from $pi" && return 1; }
  for name in $(grep -vxE 'openrouter|provider|unknown' <<< "$services"); do
    grep -qF "\"$name\"" "$list" || { echo "PI_SERVICES in $list lacks $name" && missing=1; }
  done
  [ -z "$missing" ]
}

stories() {
  cd apps/server && vp test run stories --maxWorkers=8
}

echo "comparing with T3 Code $base"
check private-things private_things &
jobs+=($!)
if command -v pi > /dev/null; then
  check services-of-pi services_of_pi &
  jobs+=($!)
else
  echo "services-of-pi: not compared, because Pi is not installed here"
fi
check changed-files vp run check:changed "$base" --compact &
jobs+=($!)
check stories stories &
jobs+=($!)
failed=
for job in "${jobs[@]}"; do wait "$job" || failed=1; done
[ -z "$failed" ]
