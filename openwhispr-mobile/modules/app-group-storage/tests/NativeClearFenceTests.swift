import Foundation

@main
struct NativeClearFenceTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let oldDirectory = directory.appendingPathComponent("legacy")
    try FileManager.default.createDirectory(at: oldDirectory, withIntermediateDirectories: true)
    try "1700000001000,".write(to: oldDirectory.appendingPathComponent("group.example.keyboard_cleared_before"), atomically: true, encoding: .utf8)
    let legacyAuthority = TakeAuthority(journal: TakeJournal(directory: oldDirectory))
    let hidden = try NativeLegacyFence.blocked(authority: legacyAuthority,
      historyIDs: ["1700000000000-history", "1700000003000-new"]) { ["1700000000000-inventory"] }
    precondition(Set(hidden) == Set(["1700000000000-history", "1700000000000-inventory"]),
      "The native History boundary did not cover both persisted rows and legacy recovery files")
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    let pipeline = NSRecursiveLock()
    _ = try authority.createTake(id: "old-take")
    _ = try authority.createTake(id: "active-take")

    do {
      try NativeClearFence.clear(authority: authority, pipelineLock: pipeline) { (true, nil) }
      preconditionFailure("Clear accepted an active capture without its identity")
    } catch NativeClearFence.FenceError.unverifiedActiveCapture {}
    do {
      try NativeClearFence.clear(authority: authority, pipelineLock: pipeline) { (true, "unknown-take") }
      preconditionFailure("Clear accepted an active capture absent from the journal")
    } catch TakeAuthority.AuthorityError.invalidState {}
    enum CaptureReadError: Error { case unavailable }
    do {
      try NativeClearFence.clear(authority: authority, pipelineLock: pipeline) { throw CaptureReadError.unavailable }
      preconditionFailure("Clear succeeded after the capture snapshot failed")
    } catch CaptureReadError.unavailable {}
    _ = try authority.registerRetry(takeID: "old-take")

    var lockHeld = false
    let contenderStarted = DispatchSemaphore(value: 0)
    let contenderFinished = DispatchSemaphore(value: 0)
    let observedFence = LockedResult()
    let historyOwner = "1700000000000-history"
    let historyRetry = "\(historyOwner)-retry-1700000001234"
    let historyAudio = "file:///cache/transcript-audio/1700000000000-history.m4a"
    try NativeClearFence.clear(authority: authority, pipelineLock: pipeline, legacyIDs: { ["legacy-provider"] }, historyIDs: [historyOwner, historyRetry], historyAudio: [(id: historyOwner, uri: historyAudio)]) {
      DispatchQueue.global().async {
        contenderStarted.signal()
        pipeline.lock()
        defer { pipeline.unlock(); contenderFinished.signal() }
        do {
          _ = try TakeAuthority(journal: TakeJournal(directory: directory)).registerRetry(takeID: "old-take")
        } catch TakeAuthority.AuthorityError.blocked {
          observedFence.set(true)
        } catch {}
      }
      precondition(contenderStarted.wait(timeout: .now() + 5) == .success, "The capture contender did not start")
      let done = DispatchSemaphore(value: 0)
      let result = LockedResult()
      DispatchQueue.global().async {
        let acquired = pipeline.try()
        if acquired { pipeline.unlock() }
        result.set(!acquired)
        done.signal()
      }
      precondition(done.wait(timeout: .now() + 5) == .success, "The capture lock probe did not finish")
      lockHeld = result.get()
      return (true, "active-take")
    }
    precondition(lockHeld, "Clear verified the capture outside the pipeline lock")
    precondition(contenderFinished.wait(timeout: .now() + 5) == .success && observedFence.get(),
      "A capture operation passed the pipeline before the fence committed")
    let reopened = TakeAuthority(journal: TakeJournal(directory: directory))
    let blockedLegacy = try reopened.blockedTakeIDs()
    precondition(blockedLegacy.contains("legacy-provider"), "Clear did not fence its legacy inventory")
    precondition(blockedLegacy.contains(historyRetry), "Clear did not fence a legacy History Retry")
    let retainedHistoryAudio = try reopened.erasureAudio(takeID: historyOwner)
    precondition(retainedHistoryAudio == historyAudio, "Clear did not retain the original recording obligation")
    do {
      _ = try reopened.registerRetry(takeID: "old-take")
      preconditionFailure("Clear left the old take retryable")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try reopened.registerRetry(takeID: "active-take")
    _ = try reopened.createTake(id: "new-take")
    _ = try reopened.registerRetry(takeID: "new-take")

    try journal.transaction { _, _ in
      do {
        try NativeClearFence.clear(authority: authority, pipelineLock: pipeline) { (false, nil) }
        preconditionFailure("Clear succeeded without its journal lock")
      } catch TakeJournal.JournalError.lockUnavailable {}
    }
    _ = try reopened.registerRetry(takeID: "new-take")
    try NativeClearFence.clear(authority: authority, pipelineLock: pipeline) { (false, "active-take") }
    for id in ["active-take", "new-take"] {
      do {
        _ = try reopened.registerRetry(takeID: id)
        preconditionFailure("A non-recording take survived the next Clear")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    _ = try reopened.createTake(id: "direct-active")
    _ = try reopened.createTake(id: "unrelated")
    do {
      try NativeClearFence.clear(authority: authority, pipelineLock: pipeline, directCapture: { "direct-active" }) { (true, "unrelated") }
      preconditionFailure("Clear accepted two simultaneous capture owners")
    } catch NativeClearFence.FenceError.unverifiedActiveCapture {}
    do {
      try NativeClearFence.clear(authority: authority, pipelineLock: pipeline, directCapture: { throw CaptureReadError.unavailable }) { (false, nil) }
      preconditionFailure("Clear accepted an unreadable direct capture lease")
    } catch CaptureReadError.unavailable {}
    try NativeClearFence.clear(authority: authority, pipelineLock: pipeline, directCapture: { "direct-active" }) { (false, nil) }
    _ = try reopened.registerRetry(takeID: "direct-active")
    do {
      _ = try reopened.registerRetry(takeID: "unrelated")
      preconditionFailure("Clear spared an unrelated take during direct capture")
    } catch TakeAuthority.AuthorityError.blocked {}
    print("PASS: Clear holds the capture pipeline lock and exempts only the verified active take")
  }
}

private final class LockedResult: @unchecked Sendable {
  private let lock = NSLock()
  private var value = false
  func set(_ value: Bool) { lock.lock(); self.value = value; lock.unlock() }
  func get() -> Bool { lock.lock(); defer { lock.unlock() }; return value }
}
