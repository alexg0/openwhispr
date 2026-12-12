import Foundation

@main
struct LegacyDirectWinnerTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let outbox = root.appendingPathComponent("direct-dictations")
    try FileManager.default.createDirectory(at: outbox, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let id = "1700000010000-report"
    let source = outbox.appendingPathComponent("\(id).json")
    let json = #"{"jobId":"1700000010000-report","status":"completed","userId":"account-1","startedAtMs":1700000010000,"completedAtMs":1700000014000,"durationMs":2800,"tone":"formal","text":"Send the report tomorrow.","originalText":"send the report tomorrow","engine":"cloud","cleanupApplied":true,"transcribeMs":1400,"cleanupMs":300,"translationFailed":true,"translationTarget":"es","translationLabel":"Spanish"}"#
    try Data(json.utf8).write(to: source)
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let imported = try authority.migrateLegacyWinner(id: id) { try LegacyDirectWinner.read(directory: outbox, id: id, userID: "account-1") }
    precondition(imported == .imported, "The completed legacy direct record was not migrated")
    let winner = try authority.winner(takeID: id)!
    let row = try JSONSerialization.jsonObject(with: winner.payload!) as! [String: Any]
    precondition(row["text"] as? String == "Send the report tomorrow." && row["originalText"] as? String == "send the report tomorrow")
    precondition((row["run"] as? [String: Any])?["cleanupMs"] as? Int == 300, "A recorded stage time was lost")
    precondition(row["cleanupWarning"] as? String == "Couldn't translate to Spanish. The text was left untranslated.", "A recorded translation failure was lost")
    let context = try authority.context(takeID: id)!
    let owner = (try JSONSerialization.jsonObject(with: context) as! [String: Any])["usageIdentity"] as! [String: Any]
    precondition(owner["userId"] as? String == "account-1", "The migrated take lost its owner")
    do {
      _ = try LegacyDirectWinner.read(directory: outbox, id: id, userID: "account-2")
      preconditionFailure("A different account imported the record")
    } catch LegacyDirectWinner.ImportError.invalidRecord {}
    do {
      _ = try LegacyDirectWinner.read(directory: outbox, id: "../report", userID: "account-1")
      preconditionFailure("An unsafe identity was read")
    } catch LegacyDirectWinner.ImportError.invalidRecord {}
    let noRawID = "1700000010002-no-raw"
    let noRaw = #"{"jobId":"1700000010002-no-raw","status":"completed","userId":"account-1","startedAtMs":1700000010000,"tone":"raw","text":"A note.","engine":"parakeet-v2"}"#
    try Data(noRaw.utf8).write(to: outbox.appendingPathComponent("\(noRawID).json"))
    let noRawSource = try LegacyDirectWinner.read(directory: outbox, id: noRawID, userID: "account-1")!
    let noRawRow = try JSONSerialization.jsonObject(with: noRawSource.payload) as! [String: Any]
    precondition(noRawRow["originalText"] as? String == "", "Missing original text was invented")
    precondition((noRawRow["run"] as? [String: Any])?["speechModel"] as? String == "parakeet-v2")
    let trackedID = "1700000010004-tracked"
    let tracked = #"{"jobId":"1700000010004-tracked","status":"completed","userId":"account-1","startedAtMs":1700000010000,"tone":"raw","text":"A note.","engine":"cloud","takeTracked":true}"#
    try Data(tracked.utf8).write(to: outbox.appendingPathComponent("\(trackedID).json"))
    do {
      _ = try authority.migrateLegacyWinner(id: trackedID) { try LegacyDirectWinner.read(directory: outbox, id: trackedID, userID: "account-1") }
      preconditionFailure("A tracked Cloud result bypassed transfer settlement")
    } catch LegacyDirectWinner.ImportError.invalidRecord {}
    let badID = "1700000010003-bad"
    let malformed = #"{"jobId":"1700000010003-bad","status":"completed","userId":"account-1","startedAtMs":1700000010000,"tone":"raw","text":"A note.","engine":42}"#
    try Data(malformed.utf8).write(to: outbox.appendingPathComponent("\(badID).json"))
    do {
      _ = try LegacyDirectWinner.read(directory: outbox, id: badID, userID: "account-1")
      preconditionFailure("An invalid legacy engine was treated as Cloud")
    } catch LegacyDirectWinner.ImportError.invalidRecord {}
    let link = outbox.appendingPathComponent("1700000010001-link.json")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: source)
    do {
      _ = try LegacyDirectWinner.read(directory: outbox, id: "1700000010001-link", userID: "account-1")
      preconditionFailure("A symbolic-link record was read")
    } catch LegacyDirectWinner.ImportError.unreadable {}
    let audio = outbox.appendingPathComponent("\(id).pcm")
    try Data([0, 0, 1, 0]).write(to: audio)
    try authority.acknowledgeHistory(takeID: id, version: winner.version)
    let refused = NativeRetainedAudio(authority: authority, cacheDirectory: root, directDirectory: outbox,
                                     remove: { _ in throw CocoaError(.fileWriteNoPermission) })
    let refusedRelease = try VerifiedRelease.release(refused, authority, id, winner.version)
    precondition(!refusedRelease, "A refused legacy audio deletion was reported as complete")
    precondition(FileManager.default.fileExists(atPath: source.path) && FileManager.default.fileExists(atPath: audio.path))
    let eraser = NativeRetainedAudio(authority: authority, cacheDirectory: root, directDirectory: outbox)
    let erased = try VerifiedRelease.release(eraser, authority, id, winner.version)
    precondition(erased, "The legacy outbox did not erase after acknowledgement")
    precondition(!FileManager.default.fileExists(atPath: source.path) && !FileManager.default.fileExists(atPath: audio.path))
    try authority.clear(verifiedActiveTakeID: nil)
    let blocked = try authority.migrateLegacyWinner(id: noRawID) { try LegacyDirectWinner.read(directory: outbox, id: noRawID, userID: "account-1") }
    precondition(blocked == .blocked, "Clear allowed a discovered legacy winner to return")
    print("PASS: native migration imports the account's completed legacy record under Clear")
  }
}
