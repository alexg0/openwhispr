from pathlib import Path
import http.server
import os
import subprocess
import tempfile
import threading


class Receiver(http.server.BaseHTTPRequestHandler):
    paths = []
    release = threading.Event()

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        type(self).paths.append(self.path)
        if self.path == "/started-before-error":
            assert type(self).release.wait(10), "The provider response was not released"
        elif self.path == "/release":
            type(self).release.set()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"text":"hello"}')

    def log_message(self, *args):
        pass


def main():
    module = Path(__file__).resolve().parents[1]
    app_group = module.parent / "app-group-storage"
    with tempfile.TemporaryDirectory(prefix="provider-admission-") as temporary:
        executable = str(Path(temporary) / "tests")
        subprocess.run([
            "swiftc", "-swift-version", "5", "-o", executable,
            str(app_group / "ios/TakeJournal.swift"),
            str(app_group / "ios/TakeAuthority.swift"),
            str(module / "ios/ProviderRequestTransport.swift"),
            str(module / "ios/GuardedProviderCompletion.swift"),
            str(module / "ios/ProviderJobMetadata.swift"),
            str(module / "ios/ProviderRecoveryStore.swift"),
            str(module / "tests/ProviderAdmissionTests.swift"), "-lsqlite3",
        ], check=True)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        suite_prefix = f"org.openwhispr.provider-test.{Path(temporary).name}"
        try:
            environment = dict(os.environ, PROVIDER_ADMISSION_TEST_URL=f"http://127.0.0.1:{server.server_port}",
                               PROVIDER_ADMISSION_TEST_ID=suite_prefix)
            subprocess.run([executable], env=environment, check=True, timeout=30)
            assert Receiver.paths[0] == "/allowed" and sorted(Receiver.paths[1:]) == ["/release", "/started-before-error"], f"Unexpected provider requests: {Receiver.paths}"
            print("PASS: loopback received only the started requests and release control")
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
            for suffix in ("sync", "route", "audio", "index"):
                subprocess.run(["defaults", "delete", f"{suite_prefix}.{suffix}"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)


if __name__ == "__main__":
    main()
