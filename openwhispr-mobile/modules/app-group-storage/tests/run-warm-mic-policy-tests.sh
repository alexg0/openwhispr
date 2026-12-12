#!/usr/bin/env bash
# Compiles the warm mic policy with its tests and runs them. AVAudioSession doesn't exist in
# the macOS SDK, so this builds for Mac Catalyst.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
sdk="$(xcrun --sdk macosx --show-sdk-path)"
swiftc -swift-version 5 -parse-as-library \
  -target "$(uname -m)-apple-ios17.0-macabi" -sdk "$sdk" \
  -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks" \
  -o "$build_dir/warm-mic-policy-tests" \
  "$here/../ios/WarmMicPolicy.swift" \
  "$here/WarmMicPolicyTests.swift"
"$build_dir/warm-mic-policy-tests"
