#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
suite="org.openwhispr.hotkey-capture-test.$(basename "$build_dir")"
trap 'defaults delete "$suite" >/dev/null 2>&1 || true; rm -rf "$build_dir"' EXIT
export HOTKEY_CAPTURE_TEST_SUITE="$suite"
swiftc -swift-version 5 -o "$build_dir/hotkey-capture-publisher-tests" \
  "$here/../../../modules/app-group-storage/ios/TakeJournal.swift" \
  "$here/../../../modules/app-group-storage/ios/TakeAuthority.swift" \
  "$here/../ios/HotkeyDictationLogic.swift" "$here/../ios/HotkeyCapturePublisher.swift" \
  "$here/HotkeyCapturePublisherTests.swift"
"$build_dir/hotkey-capture-publisher-tests"
