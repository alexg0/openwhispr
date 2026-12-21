import Foundation

@main
struct KeyboardCapturePublisherTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let suite = ProcessInfo.processInfo.environment["KEYBOARD_CAPTURE_TEST_SUITE"]!
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    defaults.set("previous transcript", forKey: "keyboard_pending_transcript")
    defaults.set("previous job", forKey: "keyboard_pending_transcript_job_id")
    defaults.set("1", forKey: "keyboard_stop_requested")
    defaults.set("previous request", forKey: "keyboard_agent_request")
    var notifications = 0
    var admissionAtNotification = false
    let started = KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "keyboard-42", startedAt: 1700000000000) {
      notifications += 1
      do {
        try TakeAuthority(journal: TakeJournal(directory: directory)).admitCapture(takeID: "keyboard-42", ownerIsCurrent: {
          defaults.synchronize() && defaults.string(forKey: "keyboard_recording_job_id") == "keyboard-42"
        }, start: { admissionAtNotification = true })
      } catch {
        admissionAtNotification = false
      }
    }
    precondition(started && notifications == 1 && admissionAtNotification, "The keyboard did not publish an admissible owner before notification")
    precondition(defaults.string(forKey: "keyboard_recording_job_id") == "keyboard-42", "The keyboard did not publish its exact take owner")
    precondition(defaults.string(forKey: "keyboard_start_requested_at_ms") == "1700000000000" &&
      defaults.string(forKey: "keyboard_transcription_status") == "recording" &&
      defaults.string(forKey: "keyboard_transcription_status_updated_at_ms") == "1700000000000", "The keyboard did not publish its start handshake")
    precondition(defaults.string(forKey: "keyboard_stop_requested") == "0" &&
      defaults.string(forKey: "keyboard_pending_transcript") == nil &&
      defaults.string(forKey: "keyboard_pending_transcript_job_id") == nil, "The keyboard retained the previous take's start state")
    precondition(defaults.string(forKey: "keyboard_agent_request") == "previous request", "The keyboard lost its agent request")
    try journal.transaction { _, _ in
      let refused = KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
        jobID: "keyboard-43", startedAt: 1700000000001) { notifications += 1 }
      precondition(!refused && notifications == 1, "The keyboard notified a start without the shared lock")
    }
    precondition(defaults.string(forKey: "keyboard_recording_job_id") == "keyboard-42" &&
      defaults.string(forKey: "keyboard_start_requested_at_ms") == "1700000000000", "A refused publication changed the previous owner")
    var cancelEffects = 0
    defaults.set("newer-take", forKey: "keyboard_recording_job_id")
    let staleCancel = KeyboardCapturePublisher.cancel(defaults: defaults, authority: authority, jobID: "keyboard-42") {
      cancelEffects += 1
    }
    precondition(!staleCancel && cancelEffects == 0, "A stale owner cancelled a take")
    defaults.set("keyboard-42", forKey: "keyboard_recording_job_id")
    try journal.transaction { _, _ in
      let lockedCancel = KeyboardCapturePublisher.cancel(defaults: defaults, authority: authority, jobID: "keyboard-42") {
        cancelEffects += 1
      }
      precondition(!lockedCancel && cancelEffects == 0, "A cancellation effect ran without the journal lock")
    }
    let cancelled = KeyboardCapturePublisher.cancel(defaults: defaults, authority: authority, jobID: "keyboard-42") {
      cancelEffects += 1
    }
    precondition(cancelled && cancelEffects == 1, "The current owner's cancellation effect did not run")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "keyboard-42")
      preconditionFailure("A cancelled take allowed a retry after reopening")
    } catch TakeAuthority.AuthorityError.blocked {}

    precondition(KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "keyboard-44", startedAt: 1700000000002) {}, "The next take did not start")
    enum EffectFailure: Error { case refused }
    let effectFailed = KeyboardCapturePublisher.cancel(defaults: defaults, authority: authority, jobID: "keyboard-44") {
      throw EffectFailure.refused
    }
    precondition(!effectFailed, "A failed cancellation effect was reported as complete")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "keyboard-44")
      preconditionFailure("A failed cancellation effect rolled back its durable verdict")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "keyboard-45", startedAt: 1700000000003) {}, "The next take did not start")
    defaults.set("1", forKey: "keyboard_recording_active")
    var stopNotifications = 0
    let staleStop = KeyboardCapturePublisher.cancelRecording(defaults: defaults, authority: authority,
      jobID: "keyboard-44", stoppedAt: 1700000000004) { stopNotifications += 1 }
    precondition(!staleStop && stopNotifications == 0 && defaults.string(forKey: "keyboard_stop_requested") == "0",
      "A stale cancel signalled a newer capture")
    let stopped = KeyboardCapturePublisher.cancelRecording(defaults: defaults, authority: authority,
      jobID: "keyboard-45", stoppedAt: 1700000000004) {
      stopNotifications += 1
      precondition(defaults.string(forKey: "keyboard_cancel_requested") == "1" &&
        defaults.string(forKey: "keyboard_stop_requested") == "1" &&
        defaults.string(forKey: "keyboard_stop_requested_at_ms") == "1700000000004" &&
        defaults.string(forKey: "keyboard_recording_active") == "0" &&
        defaults.string(forKey: "keyboard_transcription_status") != "transcribing", "Cancel notified before its handshake or left Transcribing")
      do {
        _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "keyboard-45")
        preconditionFailure("Cancel notification ran outside the authority lock")
      } catch TakeJournal.JournalError.lockUnavailable {} catch { preconditionFailure("Unexpected authority error: \(error)") }
    }
    precondition(stopped && stopNotifications == 1, "The current take did not signal cancellation")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "keyboard-45")
      preconditionFailure("A signalled cancellation allowed Retry after reopening")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "keyboard-46", startedAt: 1700000000005) {}, "The next take did not start")
    defaults.set("transcript", forKey: "keyboard_pending_transcript")
    defaults.set("keyboard-46", forKey: "keyboard_pending_transcript_job_id")
    defaults.set("older raw text", forKey: "keyboard_orphaned_raw_transcript")
    defaults.set("keyboard-42", forKey: "keyboard_orphaned_raw_transcript_job_id")
    precondition(!KeyboardCapturePublisher.cancelProcessing(defaults: defaults, authority: authority, jobID: "keyboard-45"),
      "A stale processing cancel changed the new take")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "transcript", "A stale processing cancel removed the current transcript")
    precondition(KeyboardCapturePublisher.cancelProcessing(defaults: defaults, authority: authority, jobID: "keyboard-46"),
      "The current processing take was not cancelled")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == nil &&
      defaults.string(forKey: "keyboard_pending_transcript_job_id") == nil &&
      defaults.string(forKey: "keyboard_cancel_requested") == "1" &&
      defaults.string(forKey: "keyboard_transcription_status") == "idle", "The cancelled processing take remained deliverable")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == "older raw text" &&
      defaults.string(forKey: "keyboard_orphaned_raw_transcript_job_id") == "keyboard-42", "Processing cancel removed another take's raw text")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "keyboard-46")
      preconditionFailure("A processing cancellation allowed Retry after reopening")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(KeyboardCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "keyboard-47", startedAt: 1700000000006) {}, "The next take did not start")
    defaults.set("older transcript", forKey: "keyboard_pending_transcript")
    defaults.set("keyboard-42", forKey: "keyboard_pending_transcript_job_id")
    defaults.set("raw text", forKey: "keyboard_orphaned_raw_transcript")
    defaults.set("keyboard-47", forKey: "keyboard_orphaned_raw_transcript_job_id")
    precondition(KeyboardCapturePublisher.cancelProcessing(defaults: defaults, authority: authority, jobID: "keyboard-47"),
      "The next processing take was not cancelled")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == nil &&
      defaults.string(forKey: "keyboard_orphaned_raw_transcript_job_id") == nil, "The cancelled take's raw text remained")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "older transcript" &&
      defaults.string(forKey: "keyboard_pending_transcript_job_id") == "keyboard-42", "Processing cancel removed another take's transcript")
    print("PASS: keyboard publication and exact-owner cancellation use the durable journal")
  }
}
