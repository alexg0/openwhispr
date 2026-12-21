#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t legacy-history-erasure)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/LegacyAudioOwnership.swift" "$here/../ios/LegacyHistoryErasure.swift" "$here/LegacyHistoryErasureTests.swift" -o "$binary"
"$binary"
