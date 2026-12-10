import Foundation

@main
struct HotkeyCapturePublisherTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let suite = ProcessInfo.processInfo.environment["HOTKEY_CAPTURE_TEST_SUITE"]!
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    _ = try authority.createTake(id: "older-hotkey")
    defaults.set("old agent request", forKey: HotkeyKeys.agentRequest)
    defaults.set("old transcript", forKey: HotkeyKeys.pendingTranscript)
    defaults.set("1", forKey: HotkeyKeys.stopRequested)
    var notifications = 0
    var admissionAtNotification = false
    let started = HotkeyCapturePublisher.start(defaults: defaults, authority: authority,
      jobID: "hotkey-42", startedAt: 1700000000000) {
      notifications += 1
      do {
        try TakeAuthority(journal: TakeJournal(directory: directory)).admitCapture(takeID: "hotkey-42", ownerIsCurrent: {
          defaults.synchronize() && defaults.string(forKey: HotkeyKeys.recordingJobId) == "hotkey-42"
        }, start: { admissionAtNotification = true })
      } catch {
        admissionAtNotification = false
      }
    }
    precondition(started && notifications == 1 && admissionAtNotification, "The hotkey did not publish an admissible owner before notification")
    precondition(defaults.string(forKey: HotkeyKeys.recordingJobId) == "hotkey-42" &&
      defaults.string(forKey: HotkeyKeys.startRequestedAtMs) == "1700000000000" &&
      defaults.string(forKey: HotkeyKeys.transcriptionStatus) == "recording", "The hotkey did not publish its exact start handshake")
    precondition(defaults.string(forKey: HotkeyKeys.agentRequest) == nil &&
      defaults.string(forKey: HotkeyKeys.pendingTranscript) == nil &&
      defaults.string(forKey: HotkeyKeys.stopRequested) == "0", "The hotkey retained the previous take's state")
    try journal.transaction { _, _ in
      let refused = HotkeyCapturePublisher.start(defaults: defaults, authority: authority,
        jobID: "hotkey-43", startedAt: 1700000000001) { notifications += 1 }
      precondition(!refused && notifications == 1, "The hotkey notified a start without the shared lock")
    }
    precondition(defaults.string(forKey: HotkeyKeys.recordingJobId) == "hotkey-42" &&
      defaults.string(forKey: HotkeyKeys.startRequestedAtMs) == "1700000000000", "A refused hotkey start changed the previous owner")
    let staleCancellation = HotkeyCapturePublisher.cancelStartup(defaults: defaults, authority: authority,
      jobID: "older-hotkey", stoppedAt: 1700000000100) { notifications += 1 }
    precondition(!staleCancellation && notifications == 1 &&
      defaults.string(forKey: HotkeyKeys.recordingJobId) == "hotkey-42", "A stale timeout affected a newer owner")
    var cancelledBeforeNotification = false
    let cancelled = HotkeyCapturePublisher.cancelStartup(defaults: defaults, authority: authority,
      jobID: "hotkey-42", stoppedAt: 1700000000101) {
      notifications += 1
      do {
        try authority.admitCapture(takeID: "hotkey-42", ownerIsCurrent: { true }, start: {})
      } catch {
        cancelledBeforeNotification = true
      }
    }
    precondition(cancelled && cancelledBeforeNotification && notifications == 2 &&
      defaults.string(forKey: "keyboard_cancel_requested") == "1" &&
      defaults.string(forKey: HotkeyKeys.stopRequested) == "1", "The timed-out hotkey was not fenced before Stop")
    print("PASS: hotkey publication and exact-owner timeout cancellation")
  }
}
