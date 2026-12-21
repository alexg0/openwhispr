#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
xcrun swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/LegacyRecoveryInventory.swift" "$here/LegacyRecoveryInventoryTests.swift" -o "$build_dir/legacy-inventory-tests"
"$build_dir/legacy-inventory-tests"
