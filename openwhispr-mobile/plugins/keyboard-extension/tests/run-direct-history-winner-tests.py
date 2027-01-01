from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[3]
module = root / 'modules/app-group-storage/ios'
keyboard = root / 'plugins/keyboard-extension/ios'
with tempfile.TemporaryDirectory(prefix='direct-history-') as directory:
    binary = Path(directory) / 'test'
    subprocess.run([
        'swiftc', '-swift-version', '5', '-o', str(binary),
        str(module / 'TakeJournal.swift'), str(module / 'TakeAuthority.swift'),
        str(module / 'DirectCaptureLease.swift'), str(module / 'DirectCaptureAdmission.swift'),
        str(module / 'DirectCloudTransfer.swift'),
        str(keyboard / 'DirectDictationAudio.swift'), str(keyboard / 'DirectAudioEncoder.swift'),
        str(keyboard / 'SnippetExpander.swift'),
        str(keyboard / 'DirectAssistant.swift'),
        str(keyboard / 'DirectTakeContext.swift'),
        str(keyboard / 'DirectTakeBinding.swift'),
        str(keyboard / 'DirectDictationRequests.swift'),
        str(root / 'modules/apple-llm/ios/SpokenLanguage.swift'),
        str(keyboard / 'DirectAppleCleanup.swift'),
        str(keyboard / 'DirectLocalTranscription.swift'),
        str(keyboard / 'DirectAudioRoute.swift'),
        str(keyboard / 'KeyboardCredentialStore.swift'),
        str(keyboard / 'MeetingCaptureLease.swift'),
        str(keyboard / 'DirectDictation.swift'),
        str(keyboard / 'DirectDictationConfig.swift'), str(keyboard / 'DirectDictationStore.swift'),
        str(keyboard / 'DirectHistoryWinner.swift'),
        str(root / 'plugins/keyboard-extension/tests/DirectHistoryWinnerProcess.swift'), '-lsqlite3',
    ], check=True)
    subprocess.run([str(binary), directory], check=True, timeout=20)
