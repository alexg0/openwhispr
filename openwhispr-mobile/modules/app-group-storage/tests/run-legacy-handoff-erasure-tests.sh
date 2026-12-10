#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t legacy-handoff-erasure)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/NativeClearFence.swift" "$here/../ios/LegacyCloudRecovery.swift" "$here/../ios/LegacyHandoffErasure.swift" "$here/LegacyHandoffErasureTests.swift" -o "$binary"
"$binary"
