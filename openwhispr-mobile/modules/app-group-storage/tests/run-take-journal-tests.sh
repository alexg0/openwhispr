#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -o "$build_dir/take-journal-tests" \
  "$here/../ios/TakeJournal.swift" "$here/TakeJournalTests.swift"
"$build_dir/take-journal-tests"
