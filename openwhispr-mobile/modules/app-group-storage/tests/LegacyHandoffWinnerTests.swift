import Foundation

@main
struct LegacyHandoffWinnerTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let source = root.appendingPathComponent("keyboard_unsaved_takes")
    let id = "1700000010000-report"
    let row = #"[{"jobId":"1700000010000-report","row":{"id":"1700000010000-report","jobId":"1700000010000-report","text":"Send the report.","originalText":"send the report","provider":"cloud","createdAt":1700000010000,"run":{"transcribeMs":450}}}]"#
    try Data(row.utf8).write(to: source)
    let missingProvider = #"[{"jobId":"1700000010000-report","row":{"id":"1700000010000-report","text":"Send the report."}}]"#
    try Data(missingProvider.utf8).write(to: source)
    let unprovable = try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: nil)
    precondition(unprovable == nil, "Migration invented a provider for an incomplete legacy result")
    let withAudio = #"[{"jobId":"1700000010000-report","row":{"id":"1700000010000-report","text":"Send the report.","provider":"cloud","audioUrl":"file:///recordings/report.wav"}}]"#
    try Data(withAudio.utf8).write(to: source)
    let pendingAudio = try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: nil)
    precondition(pendingAudio == nil, "Migration lost the legacy recording's retention obligation")
    try Data(row.utf8).write(to: source)
    let fallback = try LegacyHandoffWinner.read(id: id, unsavedFile: root.appendingPathComponent("absent"), fallback: row)
    precondition(fallback != nil, "A retained fallback was not read")
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let result = try authority.migrateLegacyHandoffWinner(id: id) { try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: nil) }
    precondition(result == .imported, "The recorded legacy handoff was not imported")
    let winner = try authority.winner(takeID: id)!
    guard let payload = try JSONSerialization.jsonObject(with: winner.payload!) as? [String: Any] else { preconditionFailure("Invalid winner") }
    precondition(payload["text"] as? String == "Send the report." && payload["originalText"] as? String == "send the report", "Migration lost one of the texts")
    precondition((payload["run"] as? [String: Any])?["transcribeMs"] as? Int == 450, "Migration lost recorded timing")
    let unattributed = try authority.isLegacyUnattributed(takeID: id)
    precondition(unattributed, "Migration invented an account owner")
    let suite = "legacy-handoff-test-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(row, forKey: "keyboard_unsaved_fallback")
    do {
      try authority.withAcknowledgedLegacyHandoff(takeID: id, version: winner.version) { payload in
        try LegacyHandoffWinner.retire(id: id, expected: payload, unsavedFile: source, defaults: defaults)
      }
      preconditionFailure("Unacknowledged History retired its source")
    } catch TakeAuthority.AuthorityError.blocked {}
    try authority.acknowledgeHistory(takeID: id, version: winner.version)
    try authority.withAcknowledgedLegacyHandoff(takeID: id, version: winner.version) { payload in
      try LegacyHandoffWinner.retire(id: id, expected: payload, unsavedFile: source, defaults: defaults)
    }
    let retired = try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: defaults.string(forKey: "keyboard_unsaved_fallback"))
    precondition(retired == nil, "An acknowledged handoff source was not retired")
    try authority.withAcknowledgedLegacyHandoff(takeID: id, version: winner.version) { payload in
      try LegacyHandoffWinner.retire(id: id, expected: payload, unsavedFile: source, defaults: defaults)
    }
    try Data(missingProvider.utf8).write(to: source)
    do {
      try authority.withAcknowledgedLegacyHandoff(takeID: id, version: winner.version) { payload in
        try LegacyHandoffWinner.retire(id: id, expected: payload, unsavedFile: source, defaults: defaults)
      }
      preconditionFailure("Retirement erased an unclassifiable replacement")
    } catch LegacyHandoffWinner.ImportError.conflicting {}
    try Data(#"[{"jobId":"1700000010000-report","row":{"id":"1700000010000-report","text":"Changed.","provider":"cloud","createdAt":1700000010000}}]"#.utf8).write(to: source)
    do {
      try authority.withAcknowledgedLegacyHandoff(takeID: id, version: winner.version) { payload in
        try LegacyHandoffWinner.retire(id: id, expected: payload, unsavedFile: source, defaults: defaults)
      }
      preconditionFailure("Retirement erased a changed source")
    } catch LegacyHandoffWinner.ImportError.conflicting {}
    do {
      _ = try authority.migrateLegacyHandoffWinner(id: id) { try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: nil) }
      preconditionFailure("Changed source replaced an immutable handoff winner")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try authority.clear(verifiedActiveTakeID: nil)
    let cleared = try authority.migrateLegacyHandoffWinner(id: id) { try LegacyHandoffWinner.read(id: id, unsavedFile: source, fallback: nil) }
    precondition(cleared == .blocked, "A cleared handoff was restored")
    print("Legacy handoff migration preserves its recorded result without inventing an account")
  }
}
