from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading


def main():
    requests = []
    arrived = threading.Event()
    release = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            assert self.rfile.read(length) == b"audio"
            requests.append(self.path)
            arrived.set()
            if self.path == "/held":
                assert release.wait(timeout=10)
            body = b'{"code":"NO_SPEECH_DETECTED"}'
            self.send_response(422)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    module = Path(__file__).resolve().parents[1]
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory(prefix="direct-transfer-") as temporary:
            root = Path(temporary)
            binary = root / "test"
            subprocess.run([
                "swiftc", "-swift-version", "5", "-o", str(binary),
                str(module / "ios/TakeJournal.swift"), str(module / "ios/TakeAuthority.swift"),
                str(module / "ios/DirectCloudTransfer.swift"),
                str(module / "tests/DirectCloudTransferProcess.swift"), "-lsqlite3",
            ], check=True)
            endpoint = f"http://127.0.0.1:{server.server_port}"
            for name in ("blocked", "stale", "normal", "clear-after-send"):
                (root / name).mkdir()
            for name in ("blocked", "stale"):
                blocked = subprocess.run([str(binary), str(root / name), name, endpoint + "/" + name],
                                         capture_output=True, text=True, timeout=10)
                assert blocked.returncode == 0 and blocked.stdout.strip() == "BLOCKED", blocked.stderr
                assert not requests, "A covered or unauthorized direct upload reached the server"
            normal = subprocess.run([str(binary), str(root / "normal"), "normal", endpoint + "/normal"],
                                    capture_output=True, text=True, timeout=10)
            assert normal.returncode == 0 and "SILENCE" in normal.stdout, normal.stderr
            assert requests == ["/normal"], "The admitted upload did not reach the server once"
            arrived.clear()
            held = subprocess.Popen([str(binary), str(root / "clear-after-send"), "clear-after-send", endpoint + "/held"],
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
            try:
                assert held.stdout.readline().strip() == "ADMITTED"
                assert arrived.wait(timeout=10), "The admitted upload never reached the server"
                held.stdin.write("x")
                held.stdin.flush()
                assert held.stdout.readline().strip() == "CLEARED"
                release.set()
                out, err = held.communicate(timeout=10)
                assert held.returncode == 0 and "SUPPRESSED" in out, err
            finally:
                release.set()
                if held.poll() is None:
                    held.kill()
                    held.communicate()
            assert requests == ["/normal", "/held"], "Unexpected direct uploads reached the server"
            print("PASS: direct cloud admission blocks sends and suppresses completion after Clear")
    finally:
        release.set()
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    main()
