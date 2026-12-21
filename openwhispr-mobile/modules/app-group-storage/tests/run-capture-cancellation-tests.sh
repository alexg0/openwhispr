#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
suite="org.openwhispr.capture-cancel-test.$(basename "$build_dir")"
trap 'defaults delete "$suite" >/dev/null 2>&1 || true; rm -rf "$build_dir"' EXIT
export CAPTURE_CANCEL_TEST_SUITE="$suite"
swiftc -swift-version 5 -o "$build_dir/capture-cancellation-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/CaptureCancellationTests.swift"
"$build_dir/capture-cancellation-tests"
