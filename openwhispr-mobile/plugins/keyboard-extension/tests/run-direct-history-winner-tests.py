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
        str(keyboard / 'DirectDictationAudio.swift'), str(keyboard / 'DirectAudioEncoder.swift'),
        str(keyboard / 'DirectDictationStore.swift'),
        str(keyboard / 'DirectHistoryWinner.swift'),
        str(root / 'plugins/keyboard-extension/tests/direct/HistoryWinnerProcess.swift'), '-lsqlite3',
    ], check=True)
    subprocess.run([str(binary), directory], check=True, timeout=20)
