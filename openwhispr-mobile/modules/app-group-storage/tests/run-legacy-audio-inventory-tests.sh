#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t legacy-audio-inventory)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/NativeClearFence.swift" "$here/../ios/NativeRetainedAudio.swift" "$here/../ios/LegacyCloudRecovery.swift" "$here/../ios/LegacyAudioOwnership.swift" "$here/../ios/LegacyAudioInventory.swift" "$here/LegacyAudioInventoryTests.swift" -o "$binary"
"$binary"
swiftc "$here/../ios/LegacyAudioOwnership.swift" "$here/LegacyAudioOwnershipTests.swift" -o "$binary"
"$binary"
