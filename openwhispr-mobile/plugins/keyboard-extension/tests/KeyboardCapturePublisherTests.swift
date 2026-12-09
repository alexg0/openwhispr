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
    print("PASS: keyboard publisher persists its owner before admission and refuses lock contention")
  }
}
