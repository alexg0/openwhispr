#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
suite="org.openwhispr.native-capture-test.$(basename "$build_dir")"
trap 'defaults delete "$suite" >/dev/null 2>&1 || true; rm -rf "$build_dir"' EXIT
export NATIVE_CAPTURE_TEST_SUITE="$suite"
swiftc -swift-version 5 -o "$build_dir/native-capture-admission-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/../ios/NativeCaptureAdmission.swift" "$here/NativeCaptureAdmissionTests.swift"
"$build_dir/native-capture-admission-tests"
