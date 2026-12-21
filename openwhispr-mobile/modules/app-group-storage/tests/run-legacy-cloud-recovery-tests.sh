#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t legacy-cloud-recovery)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/NativeClearFence.swift" "$here/../ios/NativeRetainedAudio.swift" "$here/../ios/LegacyCloudRecovery.swift" "$here/VerifiedRelease.swift" "$here/LegacyCloudRecoveryTests.swift" -o "$binary"
"$binary"
