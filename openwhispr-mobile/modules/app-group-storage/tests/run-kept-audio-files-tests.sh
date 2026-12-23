#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/kept-audio-files-tests" \
  "$here/../ios/KeptAudioFiles.swift" "$here/KeptAudioFilesTests.swift"
"$build_dir/kept-audio-files-tests"
