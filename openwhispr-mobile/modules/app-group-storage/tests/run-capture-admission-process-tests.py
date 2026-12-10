from pathlib import Path
import fcntl
import subprocess
import tempfile


def main():
    module = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="take-capture-process-") as temporary:
        root = Path(temporary)
        binary = root / "capture-admission"
        subprocess.run([
            "swiftc", "-swift-version", "5", "-o", str(binary),
            str(module / "ios/TakeJournal.swift"),
            str(module / "ios/TakeAuthority.swift"),
            str(module / "tests/CaptureAdmissionProcess.swift"),
            "-lsqlite3",
        ], check=True)
        journal = root / "journal"
        journal.mkdir()

        def run(action, take):
            return subprocess.run([str(binary), str(journal), action, take], check=True, capture_output=True, text=True).stdout

        run("exit-during-publication", "capture-publisher-exited")
        assert (journal / "owner").read_text() == "capture-publisher-exited"
        assert "BLOCKED" in run("start", "capture-publisher-exited"), "A capture started after its publisher exited before confirmation"
        assert not (journal / "started").exists(), "An interrupted publication started recording"
        run("create", "capture-owned")
        (journal / "owner").write_text("capture-owned")
        assert "BLOCKED" in run("start", "capture-owned"), "An unpublished capture started"
        run("publish", "capture-owned")
        with (journal / "take-handoff.lock").open("r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            waiting = subprocess.Popen([str(binary), str(journal), "start", "capture-owned"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                assert waiting.stdout.readline().strip() == "READY"
                output, error = waiting.communicate(timeout=10)
                assert waiting.returncode == 0, error
                assert "LOCK_UNAVAILABLE" in output, "A capture did not refuse another process's lock"
                assert not (journal / "started").exists(), "A capture started while another process held the handoff lock"
                (journal / "owner").write_text("newer-capture")
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)
                if waiting.poll() is None:
                    waiting.kill()
                    waiting.communicate()

        assert "BLOCKED" in run("start", "capture-owned"), "A stale owner started after another process changed it"
        assert not (journal / "started").exists(), "A stale owner started recording"
        (journal / "owner").write_text("capture-owned")
        assert "STARTED" in run("start", "capture-owned"), "The current owner could not start"
        assert (journal / "started").read_text() == "started"
        (journal / "started").unlink()
        assert "BLOCKED" in run("start", "capture-owned"), "An admitted capture started twice"
        assert not (journal / "started").exists(), "A repeated admission started recording"

        run("create", "capture-interrupted")
        (journal / "owner").write_text("capture-interrupted")
        run("publish", "capture-interrupted")
        assert run("exit-after-admission", "capture-interrupted") == "READY\n"
        assert "BLOCKED" in run("start", "capture-interrupted"), "A process exit after admission replayed the capture"
        assert not (journal / "started").exists(), "An uncertain capture started again"

        run("create", "capture-cancelling")
        (journal / "owner").write_text("capture-cancelling")
        run("publish", "capture-cancelling")
        cancelling = subprocess.Popen([str(binary), str(journal), "cancel-held", "capture-cancelling"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            assert cancelling.stdout.readline().strip() == "CANCEL_COMMITTED", "Cancellation did not commit before its effect"
            assert "LOCK_UNAVAILABLE" in run("start", "capture-cancelling"), "Capture started while cancellation held the lock"
            assert not (journal / "started").exists(), "Capture started during the cancellation effect"
            output, error = cancelling.communicate(input="x", timeout=10)
            assert cancelling.returncode == 0, error
        finally:
            if cancelling.poll() is None:
                cancelling.kill()
                cancelling.communicate()
        assert (journal / "cancel-effect").read_text() == "cancelled"
        assert "BLOCKED" in run("start", "capture-cancelling"), "A durably cancelled capture started"
        assert not (journal / "started").exists(), "A cancelled capture reached the start effect"

        run("create", "capture-cancel-process-exited")
        (journal / "owner").write_text("capture-cancel-process-exited")
        run("publish", "capture-cancel-process-exited")
        (journal / "cancel-effect").unlink()
        assert run("exit-after-cancel", "capture-cancel-process-exited") == "CANCEL_COMMITTED\n"
        assert not (journal / "cancel-effect").exists(), "The interrupted cancellation unexpectedly ran its effect"
        assert "BLOCKED" in run("start", "capture-cancel-process-exited"), "An interrupted cancellation lost its durable verdict"
        assert not (journal / "started").exists(), "An interrupted cancellation allowed capture"
        run("create", "direct-writing")
        writing = subprocess.Popen([str(binary), str(journal), "direct-write-held", "direct-writing"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            assert writing.stdout.readline().strip() == "WRITE_LOCKED", "The direct write did not hold the take lock"
            assert "LOCK_UNAVAILABLE" in run("clear", "unused"), "Clear crossed a direct write while it held the take lock"
            output, error = writing.communicate(input="x", timeout=10)
            assert writing.returncode == 0 and "WROTE" in output, error
        finally:
            if writing.poll() is None:
                writing.kill()
                writing.communicate()
        assert (journal / "direct-record").read_text() == "record"
        assert "CLEARED" in run("clear", "unused")
        (journal / "direct-record").unlink()
        assert "BLOCKED" in run("direct-write", "direct-writing"), "A direct write crossed committed Clear"
        assert not (journal / "direct-record").exists(), "A covered record was recreated"
        print("PASS: cross-process owner, admission, cancellation, interruption and direct-write schedules")


if __name__ == "__main__":
    main()
