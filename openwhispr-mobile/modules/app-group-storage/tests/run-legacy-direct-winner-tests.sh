#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/legacy-direct-winner-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/../ios/LegacyDirectWinner.swift" "$here/../ios/NativeRetainedAudio.swift" "$here/VerifiedRelease.swift" "$here/LegacyDirectWinnerTests.swift"
"$build_dir/legacy-direct-winner-tests"
