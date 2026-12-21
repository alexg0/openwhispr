#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/native-retained-audio-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/../ios/NativeRetainedAudio.swift" "$here/VerifiedRelease.swift" "$here/NativeRetainedAudioTests.swift"
"$build_dir/native-retained-audio-tests"
