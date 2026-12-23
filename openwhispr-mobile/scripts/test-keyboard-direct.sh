#!/bin/sh
# Compiles and runs the keyboard's direct-dictation tests on macOS. Only sources that need no
# UIKit or WebKit are listed, so they build with plain swiftc, like the capitalization tests.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IOS="$ROOT/plugins/keyboard-extension/ios"
TESTS="$ROOT/plugins/keyboard-extension/tests"
OUT="$(mktemp -d)/keyboard-direct-tests"
swiftc -swift-version 5 -parse-as-library \
  "$IOS/DirectDictationConfig.swift" \
  "$IOS/DirectTakeContext.swift" \
  "$IOS/DirectTakeBinding.swift" \
  "$IOS/DirectHistoryWinner.swift" \
  "$ROOT/modules/app-group-storage/ios/TakeJournal.swift" \
  "$ROOT/modules/app-group-storage/ios/TakeAuthority.swift" \
  "$ROOT/modules/app-group-storage/ios/DirectCaptureLease.swift" \
  "$ROOT/modules/app-group-storage/ios/DirectCaptureAdmission.swift" \
  "$ROOT/modules/app-group-storage/ios/DirectCloudTransfer.swift" \
  "$IOS/DirectDictationAudio.swift" \
  "$IOS/DirectAudioEncoder.swift" \
  "$IOS/SnippetExpander.swift" \
  "$IOS/DirectDictationRequests.swift" \
  "$IOS/DirectAssistant.swift" \
  "$IOS/DirectDictationStore.swift" \
  "$IOS/DirectLocalTranscription.swift" \
  "$IOS/DirectAppleCleanup.swift" \
  "$ROOT/modules/apple-llm/ios/SpokenLanguage.swift" \
  "$IOS/DirectDictation.swift" \
  "$IOS/DirectAudioRoute.swift" \
  "$IOS/KeyboardCredentialStore.swift" \
  "$IOS/MeetingCaptureLease.swift" \
  "$TESTS"/direct/*.swift \
  -lsqlite3 -o "$OUT"
"$OUT" "$TESTS/fixtures"
