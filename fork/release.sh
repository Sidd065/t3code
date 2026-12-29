#!/bin/bash
# Builds a release from the newest commit. Nothing is published here; that is fork/publish.sh.
#   fork/release.sh <version> [server] [desktop] [phone]      without names: all three
#
# Runs on Linux x64. Needs vp, cargo and patchelf; for the desktop app also libsecret's development
# files, ImageMagick and xvfb; for the phone app JAVA_HOME (JDK 17) and ANDROID_HOME.
#
# COMPANION_BUILD  build copy, downloads and results, about 20 GB  (companion-build beside this checkout)
# COMPANION_KEYS   android-release.p12, android-release.pass, google-services.json and private-words.txt:
#                  a release that contains one of its lines fails  (~/.config/agent-companion)
# COMPANION_ARM    qemu-aarch64-static and root/ with an ARM system's libraries, to start the ARM server
# TRY=1            takes uncommitted changes along; publish.sh refuses the result
set -euo pipefail

CERTIFICATE=aaabc42a08ddc930
PHONE_APP=io.github.sidd065.companion
DESKTOP_PROGRAM=agent-companion-desktop
REPOSITORY=Sidd065/t3code

fail() {
  echo "release: $*" >&2
  exit 1
}

cd "$(dirname "$0")/.."
root=$PWD
version=${1:-}
[[ $version =~ ^[0-9]+\.[0-9]+\.[1-9][0-9]+$ ]] || fail "usage: fork/release.sh <version> [server] [desktop] [phone]"
shift
parts=("$@")
[ $# -gt 0 ] || parts=(server desktop phone)
build=$(realpath -m "${COMPANION_BUILD:-$root/../companion-build}")
keys=${COMPANION_KEYS:-$HOME/.config/agent-companion}
copy=$build/source out=$build/out/$version work=$build/work logs=$build/logs/$version
state=$(git rev-parse HEAD)${TRY:+ with uncommitted changes}

# Compiled programs name the folders they were built in. These settings, one for Rust and one for Clang
# in the phone app, give them neutral ones.
export RUSTFLAGS="--remap-path-prefix=$copy=/build --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
export CCC_OVERRIDE_OPTIONS="# +-ffile-prefix-map=$copy=/build"
CCC_OVERRIDE_OPTIONS+=" +-ffile-prefix-map=${GRADLE_USER_HOME:-$HOME/.gradle}=/gradle"

# 0.1.18103 is the fourth release on top of T3 Code 0.1.18.
IFS=. read -r major minor patch <<< "$version"
base=$(git tag --merged HEAD | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]{1,2})$/\1/p' | sort -V | tail -n 1)
[ "$major.$minor.$((patch / 1000))" = "$base" ] && ((patch % 1000 >= 100)) ||
  fail "$version is not a version on top of T3 Code $base: see Versions in fork/README.md"

# Runs one step with its own log. Called without a condition, or `set -e` would not count inside it.
step() {
  local name=$1 start=$SECONDS
  shift
  "$@" > "$logs/$name.log" 2>&1 &
  if wait $!; then
    echo "$name: $((SECONDS - start)) s"
  else
    echo "$name failed, the end of $logs/$name.log:" >&2
    tail -n 30 "$logs/$name.log" >&2
    return 1
  fi
}

make_copy() {
  if [ ! -e "$copy/.git" ]; then
    git worktree prune
    git worktree add --no-checkout --detach "$copy" HEAD
    git -C "$copy" sparse-checkout set --no-cone '/*' '!/.repos/'
  fi
  git -C "$copy" checkout --force --detach "$(git rev-parse HEAD)"
  # Anything else left over from the last build could end up in this one.
  git -C "$copy" clean -ffdxq -e node_modules -e target
  if [ -n "${TRY:-}" ]; then
    git diff --binary HEAD | git -C "$copy" apply --allow-empty --whitespace=nowarn
    git ls-files -z --others --exclude-standard | xargs -0 -r cp --parents -t "$copy"
  fi
  cd "$copy"
  node fork/brand.mjs
  vp i --frozen-lockfile
  node scripts/update-release-package-versions.ts "$version"
}

make_programs() {
  cd "$copy"
  cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml \
    --target x86_64-unknown-linux-gnu
  T3CODE_TELEMETRY_CHANNEL=dev vp run build:desktop:bundle
  node scripts/apply-web-brand-assets.ts production apps/server/dist/client
}

# make_executable <file> [target]
make_executable() {
  node apps/server/scripts/cli.ts build-exe --verbose ${2:+--target "$2"}
  # The program names the folder it was built in. Everything behind the name has to stay in its place.
  COPY=$copy perl -0777 -pi -e \
    's{\Q$ENV{COPY}\E}{"/build" . "/" x (length($ENV{COPY}) - 6)}ge' "apps/server/dist-exe/$1"
}

server_x64() {
  cd "$copy"
  install -D native/resource-monitor/target/x86_64-unknown-linux-gnu/release/t3-resource-monitor \
    "$work/resource-monitor/linux-x64/t3-resource-monitor"
  make_executable t3
  node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$version" \
    --resource-monitor-dir "$work/resource-monitor" --output-dir "$out"
  local archive=$out/t3-$version-linux-x64.tar.gz
  node scripts/smoke-cli-archive.ts --archive "$archive" --expect-version "$version"
  tar -xzf "$archive" -C "$work/server"
}

# Compare every external helper, including architecture-specific variants and their patches.
# Client patches are built from source and do not affect the helpers we reuse from upstream.
package_versions() {
  find "$1/node_modules" -name package.json -print0 | sort -z | (cd "$copy/apps/server" && xargs -0 node -e '
    const { execFileSync } = require("node:child_process");
    const lock = execFileSync("git", ["show", process.argv[1] + ":pnpm-lock.yaml"], {
      encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    });
    const sections = require("yaml").parseAllDocuments(lock);
    for (const { errors } of sections) if (errors.length) throw errors[0];
    const patchedDependencies = sections.find(doc => doc.has("patchedDependencies"))
      ?.get("patchedDependencies").toJSON();
    if (!patchedDependencies) throw new Error("missing patch list");
    for (const file of process.argv.slice(2)) {
      const { name, version } = JSON.parse(require("fs").readFileSync(file, "utf8"));
      if (!name || !version) continue;
      const patches = Object.entries(patchedDependencies)
        .filter(([target]) => target === name || target.startsWith(name + "@"))
        .map(([, hash]) => hash).sort();
      const family = name.replace(/-(x64|arm64)(?=-|$)/g, "-arch");
      console.log(`${family}@${version} ${patches.join(",")}`);
    }' "$2") | sort
}

# Needs no ARM machine. The program and the pages are ours; the compiled packages beside them come from
# T3 Code's own release, and have to be the versions that our x64 server was packed with.
server_arm64() {
  local name=t3-$base-linux-arm64.tar.gz downloads=$build/downloads folder=$work/arm/t3-linux-arm64
  local address=https://github.com/pingdotgg/t3code/releases/download/v$base
  git diff --quiet "v$base" HEAD -- native/resource-monitor ||
    fail "the ARM server cannot take its helpers from T3 Code v$base: they were changed here"
  mkdir -p "$downloads" "$work/arm"
  if [ ! -f "$downloads/$name" ]; then
    curl -fsSL --retry 3 "$address/SHA256SUMS" -o "$downloads/$name.sums"
    curl -fsSL --retry 3 "$address/$name" -o "$downloads/$name.part"
    mv "$downloads/$name.part" "$downloads/$name"
  fi
  (cd "$downloads" && grep " $name\$" "$name.sums" | sha256sum --check)
  tar -xzf "$downloads/$name" -C "$work/arm"
  package_versions "$work"/server/* HEAD > "$work/packages-x64"
  package_versions "$folder" "v$base" > "$work/packages-arm64"
  diff "$work/packages-x64" "$work/packages-arm64" ||
    fail "the ARM server cannot take its packages from T3 Code v$base: the versions or patches differ"

  cd "$copy"
  make_executable t3-linux-arm64 linux-arm64
  rm -r "$folder/t3" "$folder/client"
  install apps/server/dist-exe/t3-linux-arm64 "$folder/t3"
  cp -r apps/server/dist/client "$folder/client"
  find "$folder/client" -name '*.map' -delete
  patchelf --set-rpath '$ORIGIN/lib' "$folder/t3"
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const { assertLinuxArm64PageCompatibility } = await import(process.argv[1]);
    assertLinuxArm64PageCompatibility(readFileSync(process.argv[2]));
  ' "$copy/scripts/lib/linux-arm64-sea.ts" "$folder/t3"
  if [ -n "${COMPANION_ARM:-}" ]; then
    env -i HOME="$work" TMPDIR="$work" "$COMPANION_ARM/qemu-aarch64-static" -cpu cortex-a72 \
      -L "$COMPANION_ARM/root" "$folder/t3" --version | grep -F "$version"
  else
    echo "not started: COMPANION_ARM is not set"
  fi
  tar --owner=0 --group=0 --numeric-owner -C "$work/arm" \
    -czf "$out/t3-$version-linux-arm64.tar.gz" t3-linux-arm64
}

desktop_app() {
  cd "$copy"
  T3CODE_DESKTOP_OUTPUT_DIR=$work/desktop T3CODE_DESKTOP_UPDATE_REPOSITORY=$REPOSITORY \
    T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true vp run dist:desktop:artifact --platform linux \
    --target AppImage --arch x64 --build-version "$version" --skip-build --verbose
  grep -Fx "version: $version" "$work/desktop/latest-linux.yml"
  (cd "$work" && desktop/*.AppImage --appimage-extract > /dev/null)
  xvfb-run -a node scripts/smoke-desktop-app.ts --artifacts-dir "$work/desktop-check" \
    --executable "$work/squashfs-root/$DESKTOP_PROGRAM"
  (cd scripts && node --input-type=module -e '
    import { extractAll } from "@electron/asar";
    extractAll(process.argv[1], process.argv[2]);
  ' "$work/squashfs-root/resources/app.asar" "$work/desktop-app")
  mv "$work"/desktop/{*.AppImage,*.deb,latest-linux.yml} "$out/"
}

phone_app() {
  local tools apk=$out/agent-companion-$version.apk
  tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -n 1)
  cd "$copy/apps/mobile"
  cp "$keys/google-services.json" google-services.json
  export AGENT_COMPANION=1 APP_VARIANT=production T3CODE_MOBILE_VERSION=$version
  export T3CODE_ANDROID_GOOGLE_SERVICES_FILE=./google-services.json EXPO_NO_GIT_STATUS=1 CI=1
  vp exec expo prebuild --clean --platform android --no-install
  (cd android && ./gradlew app:assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon -q)

  local built=android/app/build/outputs/apk/release/app-release.apk
  "$tools/zipalign" -c -P 16 4 "$built"
  "$tools/apksigner" sign --ks "$keys/android-release.p12" --ks-type PKCS12 \
    --ks-key-alias agent-companion --ks-pass "file:$keys/android-release.pass" --out "$apk" "$built"
  rm -f "$apk.idsig"
  # A phone refuses an update that was signed with another key.
  "$tools/apksigner" verify --print-certs "$apk" | grep -F "SHA-256 digest: $CERTIFICATE"
  "$tools/aapt2" dump badging "$apk" | grep "^package: name='$PHONE_APP' .*versionName='$version'"
  mkdir -p "$work/phone"
  unzip -qo "$apk" -d "$work/phone"
}

build_server() {
  step server-x64 server_x64
  step server-arm64 server_arm64
}
build_desktop() { step desktop desktop_app; }
build_phone() { step phone phone_app; }

# What is there of the unpacked results, without other people's packages.
own_programs() {
  local path
  for path in "$work"/server/*/{t3,client} "$work"/arm/*/t3 "$work"/desktop-app/{apps,package.json} "$work/phone"; do
    if [ -e "$path" ]; then printf '%s\0' "$path"; fi
  done
}

look_through() {
  local folder found unpacked=()
  own_programs | xargs -0 node "$root/fork/brand.mjs" check
  for folder in server arm squashfs-root desktop-app phone; do
    if [ -d "$work/$folder" ]; then unpacked+=("$work/$folder"); fi
  done
  # Exit code 1 means that nothing was found, a higher one that grep could not look.
  found=$(LC_ALL=C grep -rlaF -e "$build" -f <(cat "$keys/private-words.txt" 2> /dev/null | grep .) \
    "${unpacked[@]}") || [ $? = 1 ]
  [ -z "$found" ] || fail "these files name this machine or something private:"$'\n'"$found"
}

for part in "${parts[@]}"; do
  [[ $part =~ ^(server|desktop|phone)$ ]] || fail "there is no part called $part"
done
# Parts of one release come from one state of the code.
if [ "$(cat "$out/commit.txt" 2> /dev/null)" != "$state" ] || [ ${#parts[@]} = 3 ]; then rm -rf "$out"; fi
rm -rf "$work" "$logs"
mkdir -p "$out" "$work/server" "$logs"
printf '%s\n' "$state" > "$out/commit.txt"
echo "Agent Companion $version on T3 Code $base, from ${state:0:10}${TRY:+ with uncommitted changes}"

step copy make_copy
if [[ " ${parts[*]} " =~ \ (server|desktop)\  ]]; then step programs make_programs; fi
jobs=()
for part in "${parts[@]}"; do
  "build_$part" &
  jobs+=($!)
done
failed=
for job in "${jobs[@]}"; do wait "$job" || failed=1; done
[ -z "$failed" ] || fail "$version is not finished"
step look-through look_through

cp "$copy/scripts/install.sh" "$out/"
cd "$out"
find . -maxdepth 1 -type f \( -name '*.tar.gz' -o -name '*.apk' -o -name '*.AppImage' -o -name '*.deb' \) \
  -printf '%f\0' | sort -z | xargs -0 sha256sum > SHA256SUMS
echo "finished: $out"
ls -lh "$out" | awk 'NR > 1 { print "  " $5, $9 }'
