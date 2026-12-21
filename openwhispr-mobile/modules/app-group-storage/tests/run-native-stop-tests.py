"""Compile the module's stopRecording, as written, against recording stand-ins and run it."""
from pathlib import Path
import subprocess
import tempfile


def main():
    module = Path(__file__).resolve().parents[1]
    source = (module / "ios/AppGroupStorageModule.swift").read_text()
    start = source.index("  private func stopRecording(reason: String")
    method = source[start:source.index("\n  }\n", start) + len("\n  }\n")]
    recorder = (
        "import Foundation\n\nfinal class Recorder: StopHost {\n"
        "  func stop(teardownFollows: Bool) {\n"
        "    stopRecording(reason: \"test\", teardownFollows: teardownFollows)\n  }\n\n"
        # The module's keyboard cancel key, with the same value NativeStopTests writes to defaults.
        "  let cancelRequestedKey = \"keyboard_cancel_requested\"\n"
        # Heartbeat refresh is a no-op here, like its siblings in StopHost.
        "  func refreshKeepAliveHeartbeat() {}\n"
        # The module's releaseWarmMic(reason:notifyOthers:), the overload stopRecording calls.
        "  func releaseWarmMic(reason: String, notifyOthers: Bool) { calls.append(\"release\") }\n\n"
        + method + "}\n"
    )
    with tempfile.TemporaryDirectory(prefix="native-stop-") as output:
        extracted = Path(output) / "Recorder.swift"
        extracted.write_text(recorder)
        executable = str(Path(output) / "tests")
        subprocess.run([
            "swiftc", "-swift-version", "5", "-parse-as-library", "-o", executable,
            str(extracted), str(module / "ios/KeyboardRecordingStartupGate.swift"),
            str(module / "tests/NativeStopTests.swift"),
        ], check=True)
        subprocess.run([executable], check=True)


if __name__ == "__main__":
    main()
