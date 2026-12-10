"""Exercise the production uploader's background relaunch path without React Native."""

import http.server
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import threading
import urllib.request


def main() -> None:
    if platform.system() != "Darwin":
        raise SystemExit("Background recovery tests require macOS and Xcode.")

    tests = Path(__file__).resolve().parent
    module = tests.parent
    sdk = subprocess.check_output(
        ["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True
    ).strip()
    with tempfile.TemporaryDirectory(prefix="background-recovery-") as directory:
        output = Path(directory)
        compiler = [
            "xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5",
            "-sdk", sdk, "-target", f"{platform.machine()}-apple-ios15.1-macabi",
            "-Fsystem", f"{sdk}/System/iOSSupport/System/Library/Frameworks",
            "-module-cache-path", str(output / "module-cache"),
        ]
        subprocess.run([
            *compiler, "-emit-library", "-emit-module", "-module-name", "ExpoModulesCore",
            str(tests / "ExpoModulesCoreStub.swift"),
            "-emit-module-path", str(output / "ExpoModulesCore.swiftmodule"),
            "-o", str(output / "libExpoModulesCore.dylib"),
        ], check=True)

        app_group = module.parent / "app-group-storage/ios"
        subprocess.run([
            *compiler, "-emit-library", "-emit-module", "-module-name", "AppGroupStorage",
            str(app_group / "TakeJournal.swift"), str(app_group / "TakeAuthority.swift"),
            "-emit-module-path", str(output / "AppGroupStorage.swiftmodule"),
            "-o", str(output / "libAppGroupStorage.dylib"),
        ], check=True)

        # As in the keyboard UIKit tests, append tests so private implementation
        # details remain private in production. No uploader source is rewritten.
        source = output / "BackgroundUploaderWithTests.swift"
        uploader = module / "ios/BackgroundUploaderModule.swift"
        callback = module / "plugin/BackgroundUploadAppDelegate.swift"
        regression = tests / "BackgroundUploadRecoveryTests.swift"

        def located(path: Path) -> str:
            return f"#sourceLocation(file: {json.dumps(str(path))}, line: 1)\n{path.read_text()}\n"

        source.write_text(
            located(uploader)
            + "\nclass AppDelegate: ExpoAppDelegate {\n"
            + located(callback)
            + "}\n"
            + located(regression)
        )
        executable = output / "background-recovery-tests"
        subprocess.run([
            *compiler, "-parse-as-library", "-I", str(output), "-L", str(output),
            "-lExpoModulesCore", "-lAppGroupStorage", "-Xlinker", "-rpath", "-Xlinker", str(output),
            str(source),
            str(module / "ios/ProviderRequestTransport.swift"),
            str(module / "ios/GuardedProviderCompletion.swift"),
            str(module / "ios/ProviderJobMetadata.swift"),
            str(module / "ios/ProviderRecoveryStore.swift"),
            "-o", str(executable),
        ], check=True)
        class Requests(http.server.BaseHTTPRequestHandler):
            received = []
            late_started = threading.Event()
            late_release = threading.Event()

            def do_GET(self):
                if self.path == "/provider-ready":
                    body = b"1" if self.late_started.is_set() else b"0"
                elif self.path == "/provider-release":
                    self.late_release.set()
                    body = b"released"
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                self.received.append(self.path)
                if self.path == "/provider-late":
                    self.late_started.set()
                    if not self.late_release.wait(timeout=10):
                        return
                if self.path in ("/provider-allowed", "/provider-late"):
                    body = b'{"text":"Provider transcript"}'
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    if self.path == "/provider-late":
                        self.late_started.clear()
                        self.late_release.clear()
                else:
                    self.send_response(204)
                    self.end_headers()

            def log_message(self, *_args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Requests)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            endpoint = f"http://127.0.0.1:{server.server_port}/transcribe"
            with urllib.request.urlopen(endpoint, data=b"control", timeout=5) as response:
                assert response.status == 204
            assert Requests.received == ["/transcribe"]
            Requests.received.clear()
            # Each ordering starts with fresh process-wide session state.
            for scenario in ("background-first", "foreground-first"):
                subprocess.run([str(executable), scenario], check=True, timeout=30, env={
                    **os.environ, "BACKGROUND_RECOVERY_TEST_ID": output.name,
                    "BACKGROUND_RECOVERY_TEST_URL": endpoint,
                })
            if Requests.received != ["/provider-allowed", "/provider-late", "/provider-late", "/provider-allowed", "/provider-late", "/provider-late"]:
                raise AssertionError(f"Blocked uploads reached the server or allowed controls were missing: {Requests.received}")
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


if __name__ == "__main__":
    main()
