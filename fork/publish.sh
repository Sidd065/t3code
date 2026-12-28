#!/bin/bash
# Publishes what fork/release.sh built, after a person has agreed to it.
#   fork/publish.sh <results folder>
#
# Needs gh, signed in with write access; the folder can be copied to a computer that has it. Write
# notes.md into the folder first: what is new, in plain words. The release stays a draft until every
# file has arrived, so nobody is offered half an update. After an interruption, run it again.
set -euo pipefail

REPOSITORY=Sidd065/t3code

fail() {
  echo "publish: $*" >&2
  exit 1
}

cd "${1:?usage: fork/publish.sh <results folder>}"
version=$(basename "$PWD")
tag=v$version
commit=$(cat commit.txt)
files=(
  "t3-$version-linux-x64.tar.gz" "t3-$version-linux-arm64.tar.gz" "agent-companion-$version.apk"
  "Agent-Companion-x86_64.AppImage" "Agent-Companion-$version-amd64.deb"
  latest-linux.yml install.sh SHA256SUMS
)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "this was built with uncommitted changes"
[ -s notes.md ] || fail "notes.md is missing"
for file in "${files[@]}"; do [ -s "$file" ] || fail "$file is missing"; done
sha256sum --check --quiet SHA256SUMS
gh api "repos/$REPOSITORY/commits/$commit" --silent || fail "push $commit first"

draft=$(gh release view "$tag" --repo "$REPOSITORY" --json isDraft --jq .isDraft 2> /dev/null || true)
[ "$draft" != false ] || fail "$tag is already published"
if [ -z "$draft" ]; then
  gh release create "$tag" --repo "$REPOSITORY" --draft --target "$commit" \
    --title "Agent Companion $version" --notes-file notes.md
fi
gh release upload "$tag" --repo "$REPOSITORY" --clobber "${files[@]}"

arrived=$(gh api "repos/$REPOSITORY/releases" --jq ".[] | select(.tag_name == \"$tag\") | .assets[] |
  (.digest | ltrimstr(\"sha256:\")) + \"  \" + .name" | sort)
[ "$arrived" = "$(sha256sum "${files[@]}" | sort)" ] || fail "the files on GitHub differ from these; $tag stays a draft"
gh release edit "$tag" --repo "$REPOSITORY" --draft=false --latest
