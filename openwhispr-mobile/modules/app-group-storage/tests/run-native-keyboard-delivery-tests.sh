#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/native-keyboard-delivery-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/../ios/NativeKeyboardDelivery.swift" "$here/NativeKeyboardDeliveryTests.swift" -lsqlite3
"$build_dir/native-keyboard-delivery-tests"
