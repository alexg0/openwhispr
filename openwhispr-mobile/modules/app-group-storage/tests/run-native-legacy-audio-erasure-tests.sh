#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
binary="$(mktemp -t native-legacy-audio-erasure)"
trap 'rm -f "$binary"' EXIT
swiftc "$here/../ios/TakeJournal.swift" "$here/../ios/TakeAuthority.swift" "$here/../ios/NativeClearFence.swift" "$here/../ios/NativeRetainedAudio.swift" "$here/../ios/LegacyCloudRecovery.swift" "$here/../ios/LegacyAudioOwnership.swift" "$here/../ios/LegacyAudioInventory.swift" "$here/../ios/NativeLegacyAudioErasure.swift" "$here/../ios/DirectOutboxErasure.swift" "$here/NativeLegacyAudioErasureTests.swift" -o "$binary"
"$binary"
