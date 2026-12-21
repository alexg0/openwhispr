#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
suite="org.openwhispr.keyboard-capture-test.$(basename "$build_dir")"
trap 'defaults delete "$suite" >/dev/null 2>&1 || true; rm -rf "$build_dir"' EXIT
export KEYBOARD_CAPTURE_TEST_SUITE="$suite"
swiftc -swift-version 5 -o "$build_dir/keyboard-capture-publisher-tests" \
  "$here/../../../modules/app-group-storage/ios/TakeJournal.swift" \
  "$here/../../../modules/app-group-storage/ios/TakeAuthority.swift" \
  "$here/../ios/KeyboardCapturePublisher.swift" "$here/KeyboardCapturePublisherTests.swift"
"$build_dir/keyboard-capture-publisher-tests"
