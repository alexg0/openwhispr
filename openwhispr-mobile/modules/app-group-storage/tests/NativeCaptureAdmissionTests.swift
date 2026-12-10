import Foundation

private final class ChangedOwnerDefaults: UserDefaults {
  var synchronizations = 0
  override func synchronize() -> Bool {
    synchronizations += 1
    if synchronizations == 2 {
      super.set("newer-capture", forKey: "keyboard_recording_job_id")
    }
    return super.synchronize()
  }
}

@main
struct NativeCaptureAdmissionTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let suite = ProcessInfo.processInfo.environment["NATIVE_CAPTURE_TEST_SUITE"]!
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    var started: [String] = []
    func attempt(_ expected: String, _ preferences: UserDefaults = defaults) -> Bool {
      NativeCaptureAdmission.start(expectedTakeID: expected, defaults: preferences, authority: authority) { takeID in
        started.append(takeID)
        return true
      }
    }
    precondition(!attempt("original-capture") && started.isEmpty, "Native capture started without an owner")
    _ = try authority.createTake(id: "unpublished-capture")
    defaults.set("unpublished-capture", forKey: "keyboard_recording_job_id")
    precondition(!attempt("unpublished-capture") && started.isEmpty, "Native capture started an unpublished take")
    _ = try authority.createPublishedKeyboardCapture(takeID: "different-capture", defaults: defaults)
    _ = try authority.createPublishedKeyboardCapture(takeID: "original-capture", defaults: defaults)
    precondition(!attempt("different-capture") && started.isEmpty, "Native capture started a take other than the requested owner")
    precondition(attempt("original-capture") && started == ["original-capture"], "Native capture did not start the published take")
    precondition(!attempt("original-capture") && started == ["original-capture"], "Native capture replayed an admitted take")
    _ = try authority.createPublishedKeyboardCapture(takeID: "cancelled-capture", defaults: defaults)
    try authority.cancel(takeID: "cancelled-capture")
    precondition(!attempt("cancelled-capture") && started == ["original-capture"], "Native capture started a cancelled take")
    _ = try authority.createPublishedKeyboardCapture(takeID: "cleared-capture", defaults: defaults)
    try authority.clear(verifiedActiveTakeID: nil)
    precondition(!attempt("cleared-capture") && started == ["original-capture"], "Native capture started a cleared take")
    _ = try authority.createPublishedKeyboardCapture(takeID: "old-capture", defaults: defaults)
    _ = try authority.createPublishedKeyboardCapture(takeID: "newer-capture", defaults: defaults)
    defaults.set("old-capture", forKey: "keyboard_recording_job_id")
    defaults.synchronize()
    let changedOwner = ChangedOwnerDefaults(suiteName: suite)!
    precondition(!attempt("old-capture", changedOwner) && started == ["original-capture"], "Native capture started after its owner changed")
    precondition(attempt("newer-capture") && started == ["original-capture", "newer-capture"], "Native capture did not start the new owner")
    _ = try authority.createPublishedKeyboardCapture(takeID: "locked-capture", defaults: defaults)
    try journal.transaction { _, _ in
      precondition(!attempt("locked-capture") && started.count == 2, "Native capture started without the shared lock")
    }
    precondition(attempt("locked-capture") && started.last == "locked-capture", "Native capture did not start after the lock returned")
    _ = try authority.createPublishedKeyboardCapture(takeID: "uncertain-capture", defaults: defaults)
    let failedStart = NativeCaptureAdmission.start(expectedTakeID: "uncertain-capture", defaults: defaults, authority: authority) { takeID in
      started.append(takeID)
      return false
    }
    precondition(!failedStart && !attempt("uncertain-capture") && started.filter { $0 == "uncertain-capture" }.count == 1,
      "Native capture replayed a failed or uncertain start")
    var appOwner: String? = nil
    _ = try authority.createPublishedCapture(takeID: "app-take", context: Data("settings".utf8), publish: {
      appOwner = "app-take"
    }, ownerIsCurrent: { appOwner == "app-take" })
    var ownerReads = 0
    let replacedAppOwner = NativeCaptureAdmission.start(expectedTakeID: "app-take", ownerIsCurrent: {
      ownerReads += 1
      if ownerReads == 2 { appOwner = "newer-app-take" }
      return appOwner == "app-take"
    }, authority: authority) { id in started.append(id); return true }
    precondition(!replacedAppOwner && !started.contains("app-take"), "An app capture started after its owner changed")
    appOwner = "app-take"
    let appStarted = NativeCaptureAdmission.start(expectedTakeID: "app-take", ownerIsCurrent: {
      appOwner == "app-take"
    }, authority: authority) { id in started.append(id); return true }
    precondition(appStarted && started.last == "app-take", "The current app capture did not start")
    print("PASS: native capture admission enforces owner, fence, cancellation and one-shot start")
  }
}
