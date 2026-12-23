#!/bin/sh
# Typechecks AppleLLMModule.swift on macOS against a stand-in ExpoModulesCore, so a
# change that stops the module compiling fails CI instead of the iPhone build.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d)"
swiftc -swift-version 5 -parse-as-library -emit-module -module-name ExpoModulesCore \
  -emit-module-path "$OUT/ExpoModulesCore.swiftmodule" -emit-library -o "$OUT/libExpoModulesCore.dylib" \
  "$ROOT/scripts/stubs/ExpoModulesCore.swift"
swiftc -swift-version 5 -typecheck -I "$OUT" \
  "$ROOT/modules/apple-llm/ios/AppleLLMModule.swift" \
  "$ROOT/modules/apple-llm/ios/SpokenLanguage.swift"
echo "AppleLLMModule typechecked"
