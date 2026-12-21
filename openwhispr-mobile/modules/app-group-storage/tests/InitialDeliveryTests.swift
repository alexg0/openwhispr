import Foundation

@main
struct InitialDeliveryTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = TakeJournal(directory: root)
    let authority = TakeAuthority(journal: journal)
    let payload = Data("{\"text\":\"The meeting starts at noon.\"}".utf8)
    _ = try authority.createTake(id: "keyboard-take-1")
    _ = try authority.recordVerdict(takeID: "keyboard-take-1", ordinal: 0, verdict: .success(payload))
    let version = try authority.winner(takeID: "keyboard-take-1")!.version
    func blocked(_ id: String, _ version: String, owner: Bool = true) throws {
      do {
        try authority.claimInitialDelivery(takeID: id, version: version, ownerIsCurrent: { owner }) { _ in
          preconditionFailure("A blocked delivery reached the field")
        }
        preconditionFailure("Delivery was not blocked")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    try blocked("keyboard-take-1", "wrong-version")
    try blocked("keyboard-take-1", version, owner: false)
    let stagedFile = root.appendingPathComponent("staged-delivery.json")
    try authority.stageInitialDelivery(takeID: "keyboard-take-1", version: version, ownerIsCurrent: { true }) { actual in
      do {
        try journal.transaction { _, _ in }
        preconditionFailure("Staging ran outside the journal lock")
      } catch TakeJournal.JournalError.lockUnavailable {}
      try actual.write(to: stagedFile)
    }
    let staged = try Data(contentsOf: stagedFile)
    precondition(staged == payload, "Staging must preserve the winning payload")
    var delivered: Data?
    try authority.claimInitialDelivery(takeID: "keyboard-take-1", version: version, ownerIsCurrent: {
      do {
        try journal.transaction { _, _ in }
        preconditionFailure("Owner was checked outside the journal lock")
      } catch TakeJournal.JournalError.lockUnavailable {}
      return true
    }) { actual in
      do {
        try journal.transaction { _, _ in }
        preconditionFailure("Delivery ran outside the journal lock")
      } catch TakeJournal.JournalError.lockUnavailable {}
      delivered = actual
    }
    precondition(delivered == payload, "Delivery must use the exact winning payload")
    try blocked("keyboard-take-1", version)
    do {
      try authority.stageInitialDelivery(takeID: "keyboard-take-1", version: version, ownerIsCurrent: { true }) { _ in }
      preconditionFailure("A claimed delivery was staged again")
    } catch TakeAuthority.AuthorityError.blocked {}
    let reopened = TakeAuthority(journal: TakeJournal(directory: root))
    do {
      try reopened.claimInitialDelivery(takeID: "keyboard-take-1", version: version, ownerIsCurrent: { true }) { _ in }
      preconditionFailure("A claimed delivery replayed after reopening")
    } catch TakeAuthority.AuthorityError.blocked {}

    _ = try authority.createTake(id: "keyboard-take-2")
    _ = try authority.recordVerdict(takeID: "keyboard-take-2", ordinal: 0, verdict: .success(payload))
    let uncertainVersion = try authority.winner(takeID: "keyboard-take-2")!.version
    enum EffectError: Error { case uncertain }
    do {
      try authority.claimInitialDelivery(takeID: "keyboard-take-2", version: uncertainVersion, ownerIsCurrent: { true }) { _ in
        throw EffectError.uncertain
      }
      preconditionFailure("The failed delivery was reported as successful")
    } catch EffectError.uncertain {}
    try blocked("keyboard-take-2", uncertainVersion)

    _ = try authority.createTake(id: "keyboard-take-3")
    let retry = try authority.registerRetry(takeID: "keyboard-take-3")
    _ = try authority.recordVerdict(takeID: "keyboard-take-3", ordinal: retry, verdict: .success(payload))
    _ = try authority.recordVerdict(takeID: "keyboard-take-3", ordinal: 0, verdict: .failure)
    // Automatic fallback: the attempt that won is the one delivered, once.
    let fallbackVersion = try authority.winner(takeID: "keyboard-take-3")!.version
    var fallbackDelivered = false
    try authority.claimInitialDelivery(takeID: "keyboard-take-3", version: fallbackVersion, ownerIsCurrent: { true }) { _ in
      fallbackDelivered = true
    }
    precondition(fallbackDelivered, "A fallback winner must be delivered through the claim")
    try blocked("keyboard-take-3", fallbackVersion)

    _ = try authority.createTake(id: "keyboard-take-4")
    _ = try authority.recordVerdict(takeID: "keyboard-take-4", ordinal: 0, verdict: .success(payload))
    let staleVersion = try authority.winner(takeID: "keyboard-take-4")!.version
    _ = try authority.createTake(id: "keyboard-take-5")
    try blocked("keyboard-take-4", staleVersion)
    _ = try authority.recordVerdict(takeID: "keyboard-take-5", ordinal: 0, verdict: .success(payload))
    let cancelledVersion = try authority.winner(takeID: "keyboard-take-5")!.version
    try authority.cancel(takeID: "keyboard-take-5")
    try blocked("keyboard-take-5", cancelledVersion)
    _ = try authority.migrateLegacyTake(id: "legacy-take", readContext: { Data("legacy".utf8) })
    _ = try authority.recordVerdict(takeID: "legacy-take", ordinal: 0, verdict: .success(payload))
    try blocked("legacy-take", try authority.winner(takeID: "legacy-take")!.version)
    _ = try authority.createTake(id: "keyboard-take-6")
    _ = try authority.recordVerdict(takeID: "keyboard-take-6", ordinal: 0, verdict: .success(payload))
    let clearedVersion = try authority.winner(takeID: "keyboard-take-6")!.version
    try authority.clear(verifiedActiveTakeID: nil)
    try blocked("keyboard-take-6", clearedVersion)
    do {
      try authority.stageInitialDelivery(takeID: "keyboard-take-6", version: clearedVersion, ownerIsCurrent: { true }) { _ in }
      preconditionFailure("A cleared delivery was staged")
    } catch TakeAuthority.AuthorityError.blocked {}
    print("PASS: Initial delivery is exact-owner, one-shot, original-only and fenced")
  }
}
