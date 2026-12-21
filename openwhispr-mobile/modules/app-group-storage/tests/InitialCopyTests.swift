import Foundation

@main
struct InitialCopyTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    let payload = Data("{\"text\":\"The meeting starts at noon.\"}".utf8)
    let baseline = TakeAuthority.PasteboardBaseline(changeCount: 12, continuity: "current-session")
    func winner(_ id: String) throws -> String {
      _ = try authority.createTake(id: id)
      _ = try authority.recordVerdict(takeID: id, ordinal: 0, verdict: .success(payload))
      return try authority.winner(takeID: id)!.version
    }
    func blocked(_ body: () throws -> Void) throws {
      do { try body(); preconditionFailure("A blocked copy was allowed") }
      catch TakeAuthority.AuthorityError.blocked {}
    }
    let first = try winner("first-take")
    try blocked { try authority.claimInitialCopy(takeID: "first-take", version: "stale", ownerIsCurrent: { true }) { _ in } }
    try blocked { try authority.claimInitialCopy(takeID: "first-take", version: first, ownerIsCurrent: { false }) { _ in } }
    var written: Data?
    try authority.claimInitialCopy(takeID: "first-take", version: first, ownerIsCurrent: { true }) { data in
      do { try journal.transaction { _, _ in }; preconditionFailure("Copy escaped the handoff lock") }
      catch TakeJournal.JournalError.lockUnavailable {}
      written = data
    }
    precondition(written == payload, "Initial copy must carry the winning payload")
    try blocked { try authority.claimInitialCopy(takeID: "first-take", version: first, ownerIsCurrent: { true }) { _ in } }
    try blocked { try authority.prepareDeferredCopy(takeID: "first-take", version: first, baseline: baseline) }
    let reopened = TakeAuthority(journal: TakeJournal(directory: directory))
    try blocked { try reopened.claimInitialCopy(takeID: "first-take", version: first, ownerIsCurrent: { true }) { _ in } }
    enum EffectError: Error { case uncertain }
    let second = try winner("uncertain-take")
    do {
      try authority.claimInitialCopy(takeID: "uncertain-take", version: second, ownerIsCurrent: { true }) { _ in throw EffectError.uncertain }
      preconditionFailure("A failed copy reported success")
    } catch EffectError.uncertain {}
    try blocked { try authority.prepareDeferredCopy(takeID: "uncertain-take", version: second, baseline: baseline) }
    let third = try winner("deferred-take")
    try authority.prepareDeferredCopy(takeID: "deferred-take", version: third, baseline: baseline)
    try blocked { try authority.claimInitialCopy(takeID: "deferred-take", version: third, ownerIsCurrent: { true }) { _ in } }
    let old = try winner("old-take")
    _ = try authority.createTake(id: "new-take")
    try blocked { try authority.claimInitialCopy(takeID: "old-take", version: old, ownerIsCurrent: { true }) { _ in } }
    _ = try authority.createTake(id: "retry-take")
    let retry = try authority.registerRetry(takeID: "retry-take")
    _ = try authority.recordVerdict(takeID: "retry-take", ordinal: retry, verdict: .success(payload))
    _ = try authority.recordVerdict(takeID: "retry-take", ordinal: 0, verdict: .failure)
    let retryVersion = try authority.winner(takeID: "retry-take")!.version
    // Automatic fallback: the attempt that won is copied, once.
    var retryWritten: Data?
    try authority.claimInitialCopy(takeID: "retry-take", version: retryVersion, ownerIsCurrent: { true }) { retryWritten = $0 }
    precondition(retryWritten == payload, "A fallback winner must be copied through the claim")
    try blocked { try authority.claimInitialCopy(takeID: "retry-take", version: retryVersion, ownerIsCurrent: { true }) { _ in } }
    try blocked { try authority.prepareDeferredCopy(takeID: "retry-take", version: retryVersion, baseline: baseline) }
    let cancelled = try winner("cancelled-take")
    try authority.cancel(takeID: "cancelled-take")
    try blocked { try authority.claimInitialCopy(takeID: "cancelled-take", version: cancelled, ownerIsCurrent: { true }) { _ in } }
    let cleared = try winner("cleared-take")
    try authority.clear(verifiedActiveTakeID: nil)
    try blocked { try authority.claimInitialCopy(takeID: "cleared-take", version: cleared, ownerIsCurrent: { true }) { _ in } }
    print("PASS: Initial copy is one-shot, original-only, exact-owner and fenced")
  }
}
