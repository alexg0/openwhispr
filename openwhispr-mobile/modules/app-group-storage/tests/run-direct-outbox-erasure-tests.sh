#!/bin/sh
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT
swiftc -swift-version 5 -parse-as-library \
  "$ROOT/ios/TakeJournal.swift" \
  "$ROOT/ios/TakeAuthority.swift" \
  "$ROOT/ios/DirectOutboxErasure.swift" \
  "$ROOT/tests/DirectOutboxErasureTests.swift" \
  -lsqlite3 -o "$DIR/tests"
"$DIR/tests"
