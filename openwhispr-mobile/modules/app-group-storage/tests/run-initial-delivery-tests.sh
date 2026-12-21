#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/initial-delivery-tests" \
  "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" \
  "$here/InitialDeliveryTests.swift" -lsqlite3
"$build_dir/initial-delivery-tests"
