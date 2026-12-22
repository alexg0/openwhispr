#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
swiftc -swift-version 5 -parse-as-library -o "$build_dir/take-fix-tests" \
  "$here/../../../modules/app-group-storage/ios/DictionaryCandidateStore.swift" \
  "$here/../ios/TakeFixJudge.swift" "$here/../ios/TakeWatch.swift" "$here/TakeFixTests.swift"
"$build_dir/take-fix-tests"
