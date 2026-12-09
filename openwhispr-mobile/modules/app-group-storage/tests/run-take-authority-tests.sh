#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
suite="org.openwhispr.capture-test.$(basename "$build_dir")"
trap 'for suffix in real sync write second moved; do defaults delete "$suite.$suffix" >/dev/null 2>&1 || true; done; rm -rf "$build_dir"' EXIT
export TAKE_AUTHORITY_TEST_SUITE="$suite"
swiftc -swift-version 5 -o "$build_dir/take-authority-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/TakeAuthorityTests.swift"
"$build_dir/take-authority-tests"
