from pathlib import Path
import select
import subprocess
import tempfile


def main():
    module = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="direct-erasure-process-") as temporary:
        root = Path(temporary)
        binary = root / "test"
        subprocess.run([
            "swiftc", "-swift-version", "5", "-o", str(binary),
            str(module / "ios/TakeJournal.swift"),
            str(module / "ios/TakeAuthority.swift"),
            str(module / "ios/DirectOutboxErasure.swift"),
            str(module / "tests/DirectOutboxErasureProcess.swift"), "-lsqlite3",
        ], check=True)
        subprocess.run([str(binary), str(root), "prepare"], check=True)
        erase = subprocess.Popen([str(binary), str(root), "erase"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        writer = None
        try:
            assert erase.stdout.readline().strip() == "ERASING", "Erasure did not reach its held delete"
            writer = subprocess.Popen([str(binary), str(root), "write"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
            assert writer.stdout.readline().strip() == "ATTEMPTING", "The new capture did not attempt its birth"
            assert not select.select([writer.stdout], [], [], 0.2)[0], "A new birth crossed the held erasure"
            erase.stdin.write("x")
            erase.stdin.flush()
            out, err = erase.communicate(timeout=10)
            assert erase.returncode == 0 and "ERASED" in out, err
            out, err = writer.communicate(timeout=10)
            assert writer.returncode == 0 and "WRITTEN" in out, err
            assert not (root / "direct-dictations/old.json").exists(), "The covered record survived"
            assert (root / "direct-dictations/new.json").read_text() == "new", "Erasure removed the new record"
            print("PASS: direct outbox erasure and new take birth are ordered across processes")
        finally:
            for child in (erase, writer):
                if child is not None and child.poll() is None:
                    child.kill()
                    child.communicate()


if __name__ == "__main__":
    main()
