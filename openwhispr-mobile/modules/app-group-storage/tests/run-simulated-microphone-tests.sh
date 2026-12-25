#!/usr/bin/env bash
# Compiles the Simulator's staged-speech microphone with its tests and runs them on the Mac.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
# AVAudioSourceNode needs macOS 10.15, so the target is named rather than left to the default.
swiftc -swift-version 5 -parse-as-library -D SIMULATED_MICROPHONE_TESTS \
  -target "$(uname -m)-apple-macos13.0" \
  -o "$build_dir/simulated-microphone-tests" \
  "$here/../ios/SimulatedMicrophone.swift" \
  "$here/SimulatedMicrophoneTests.swift"
"$build_dir/simulated-microphone-tests"
