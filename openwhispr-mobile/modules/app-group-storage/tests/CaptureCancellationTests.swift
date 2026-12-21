import Foundation
import SQLite3

@main
struct CaptureCancellationTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let suite = ProcessInfo.processInfo.environment["CAPTURE_CANCEL_TEST_SUITE"]!
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    _ = try authority.createPublishedKeyboardCapture(takeID: "older-capture", defaults: defaults)
    _ = try authority.createPublishedKeyboardCapture(takeID: "current-capture", defaults: defaults)
    var effects = 0
    do {
      try authority.cancelCurrentCapture(takeID: "older-capture", ownerIsCurrent: {
        defaults.synchronize() && defaults.string(forKey: "keyboard_recording_job_id") == "older-capture"
      }, afterCommit: { effects += 1 })
      preconditionFailure("A stale cancellation was accepted")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(effects == 0, "A stale cancellation changed the current capture")
    let olderRetry = try authority.registerRetry(takeID: "older-capture")
    precondition(olderRetry == 1, "A stale cancellation marked the older capture cancelled")
    var ownerCheckedUnderLock = false
    var effectUnderLock = false
    var cancelledBeforeEffect = false
    try authority.cancelCurrentCapture(takeID: "current-capture", ownerIsCurrent: {
      do { try journal.transaction { _, _ in } }
      catch TakeJournal.JournalError.lockUnavailable { ownerCheckedUnderLock = true }
      return defaults.synchronize() && defaults.string(forKey: "keyboard_recording_job_id") == "current-capture"
    }, afterCommit: {
      do { try journal.transaction { _, _ in } }
      catch TakeJournal.JournalError.lockUnavailable { effectUnderLock = true }
      var db: OpaquePointer?
      let opened = sqlite3_open_v2(directory.appendingPathComponent("take-journal.sqlite").path, &db, SQLITE_OPEN_READONLY, nil)
      defer { if let db { sqlite3_close(db) } }
      if opened == SQLITE_OK, let db {
        var statement: OpaquePointer?
        if sqlite3_prepare_v2(db, "SELECT payload FROM journal WHERE id = 1", -1, &statement, nil) == SQLITE_OK,
           let statement {
          defer { sqlite3_finalize(statement) }
          if sqlite3_step(statement) == SQLITE_ROW, let bytes = sqlite3_column_blob(statement, 0) {
            let data = Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, 0)))
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            let takes = object?["takes"] as? [[String: Any]]
            cancelledBeforeEffect = takes?.first(where: { $0["id"] as? String == "current-capture" })?["cancelled"] as? Bool == true
          }
        }
      }
      defaults.set("1", forKey: "keyboard_cancel_requested")
      effects += 1
    })
    precondition(ownerCheckedUnderLock, "Cancellation checked its owner outside the handoff lock")
    precondition(effectUnderLock, "Cancellation published its effect outside the handoff lock")
    precondition(cancelledBeforeEffect, "Cancellation published its effect before the durable verdict")
    precondition(effects == 1 && defaults.string(forKey: "keyboard_cancel_requested") == "1", "Cancellation did not publish its committed effect")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "current-capture")
      preconditionFailure("Cancellation did not survive reopening the authority")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try authority.createPublishedKeyboardCapture(takeID: "effect-failed-capture", defaults: defaults)
    enum EffectError: Error { case refused }
    do {
      try authority.cancelCurrentCapture(takeID: "effect-failed-capture", ownerIsCurrent: { true },
        afterCommit: { throw EffectError.refused })
      preconditionFailure("A refused cancellation effect was reported as successful")
    } catch EffectError.refused {}
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "effect-failed-capture")
      preconditionFailure("A refused cancellation effect undid the durable verdict")
    } catch TakeAuthority.AuthorityError.blocked {}
    print("PASS: cancellation commits for the current owner before its locked effect")
  }
}
