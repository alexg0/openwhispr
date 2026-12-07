#!/bin/sh
# Compiles and runs the on-device cleanup's language detection tests on macOS.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d)/spoken-language-tests"
swiftc -swift-version 5 -parse-as-library \
  "$ROOT/modules/apple-llm/ios/SpokenLanguage.swift" \
  "$ROOT/modules/apple-llm/tests/SpokenLanguageTests.swift" \
  -o "$OUT"
"$OUT"
