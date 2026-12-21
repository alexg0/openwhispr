#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t legacy-handoff-winner)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/NativeClearFence.swift" "$here/../ios/LegacyCloudRecovery.swift" "$here/../ios/LegacyHandoffWinner.swift" "$here/LegacyHandoffWinnerTests.swift" -o "$binary"
"$binary"
