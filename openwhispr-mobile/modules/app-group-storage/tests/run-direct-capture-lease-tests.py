from pathlib import Path
import subprocess
import tempfile


def main():
    module = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="direct-capture-lease-") as temporary:
        root = Path(temporary)
        binary = root / "lease-test"
        subprocess.run([
            "swiftc", "-swift-version", "5", "-o", str(binary),
            str(module / "ios/TakeJournal.swift"),
            str(module / "ios/TakeAuthority.swift"),
            str(module / "ios/DirectCaptureLease.swift"),
            str(module / "tests/DirectCaptureLeaseProcess.swift"), "-lsqlite3",
        ], check=True)
        journal = root / "journal"
        journal.mkdir()

        def run(action, take):
            return subprocess.run([str(binary), str(journal), action, take], check=True, capture_output=True, text=True).stdout.strip()

        def start(take):
            child = subprocess.Popen([str(binary), str(journal), "capture", take], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            assert child.stdout.readline().strip() == "CAPTURING", "Capture failed to acquire its lease"
            return child

        active = start("active-direct")
        try:
            assert run("clear", "unused") == "CLEARED"
            assert run("read", "active-direct") == "LIVE", "Clear covered the verified active capture"
            owner = journal / "direct-capture-owner"
            owner.unlink()
            refused = subprocess.run([str(binary), str(journal), "clear", "unused"], capture_output=True, text=True)
            assert refused.returncode != 0, "Clear accepted a live capture with no owner"
            owner.write_text("active-direct")
            assert run("read", "active-direct") == "LIVE", "A refused Clear covered the active capture"
            output, error = active.communicate(input="x", timeout=10)
            assert active.returncode == 0, error
        finally:
            if active.poll() is None:
                active.kill()
                active.communicate()
        assert run("clear", "unused") == "CLEARED"
        assert run("read", "active-direct") == "BLOCKED", "A stopped capture kept its exemption"

        crashed = start("crashed-direct")
        crashed.kill()
        crashed.communicate(timeout=10)
        assert run("clear", "unused") == "CLEARED"
        assert run("read", "crashed-direct") == "BLOCKED", "A crashed process kept its capture exemption"
        print("PASS: active, stopped and crashed direct capture leases across processes")


if __name__ == "__main__":
    main()
