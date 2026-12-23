import Foundation

@main
struct DirectHistoryWinnerProcess {
  static func main() throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let store = DirectDictationStore(directory: root.appendingPathComponent("outbox"), now: { 1_795_005_600_000 })
    let id = "1795005600000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    let document = UUID()
    _ = try authority.createTake(id: id)
    try store.begin(jobId: id, userId: "account-1", documentID: document, tone: "formal", engine: "cloud",
                    translationTarget: nil, translationLabel: nil)
    try store.complete(jobId: id, text: "Send the report tomorrow.", originalText: "send the report tomorrow",
                       cleanupApplied: true, translatedTo: nil, translationFailed: false, durationMs: 1800,
                       preserveAudio: true, transcribeMs: 1200, cleanupMs: 350, translateMs: 600)
    let record = store.record(jobId: id)!
    try authority.declareUnits(takeID: id, ordinal: 0, units: ["whole"])
    try authority.admit(takeID: id, ordinal: 0, transferID: "cloud-transfer", unit: "whole") {}
    do {
      _ = try DirectHistoryWinner.commit(record, authority: authority, transferIDs: ["cloud-transfer"])
      preconditionFailure("A pending upload produced a History winner")
    } catch TakeAuthority.AuthorityError.blocked {}
    let body = Data("{\"text\":\"send the report tomorrow\"}".utf8)
    let completion = try JSONSerialization.data(withJSONObject: ["status": 200, "body": body.base64EncodedString()])
    try authority.retainCompletion(takeID: id, ordinal: 0, transferID: "cloud-transfer", completion: completion)
    do {
      _ = try DirectHistoryWinner.commit(record, authority: authority, transferIDs: ["different-transfer"])
      preconditionFailure("An unrelated upload produced a History winner")
    } catch TakeAuthority.AuthorityError.blocked {}
    let winner = try DirectHistoryWinner.commit(record, authority: authority, transferIDs: ["cloud-transfer"])!
    let row = try JSONSerialization.jsonObject(with: winner.payload!) as! [String: Any]
    precondition(row["id"] as? String == id && row["text"] as? String == "Send the report tomorrow.")
    precondition(row["originalText"] as? String == "send the report tomorrow" && row["keyboardTone"] as? String == "formal",
                 "The History winner lost the original text or tone")
    precondition(row["createdAt"] as? Int64 == 1_795_005_600_000 && row["duration"] as? Double == 1.8)
    let run = row["run"] as! [String: Any]
    precondition(run["transcribeMs"] as? Int == 1200 && run["cleanupMs"] as? Int == 350 && run["translateMs"] as? Int == 600,
                 "The winning History row lost measured stage times")
    precondition(run["speechModel"] == nil && run["textModel"] == nil,
                 "A Cloud model was inferred without evidence")
    var inserted: [String] = []
    do {
      try DirectHistoryWinner.deliver(takeID: id, version: winner.version, authority: authority,
                                      ownerIsCurrent: { false }) { text, _, _, _ in inserted.append(text) }
      preconditionFailure("A stale field received a direct result")
    } catch TakeAuthority.AuthorityError.blocked {}
    try DirectHistoryWinner.deliver(takeID: id, version: winner.version, authority: authority,
                                    ownerIsCurrent: { true }) { text, raw, tone, localOnly in
      precondition(raw == "send the report tomorrow" && tone == "formal" && !localOnly)
      inserted.append(text)
    }
    precondition(inserted == ["Send the report tomorrow."])
    do {
      try DirectHistoryWinner.deliver(takeID: id, version: winner.version, authority: authority,
                                      ownerIsCurrent: { true }) { text, _, _, _ in inserted.append(text) }
      preconditionFailure("A direct result was inserted twice")
    } catch TakeAuthority.AuthorityError.blocked {}
    let localID = "1795005601000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    _ = try authority.createTake(id: localID)
    try store.begin(jobId: localID, userId: "account-1", documentID: document, tone: "raw", engine: "parakeet-v2",
                    translationTarget: nil, translationLabel: nil)
    try store.complete(jobId: localID, text: "private note", originalText: "private note", cleanupApplied: nil,
                       translatedTo: nil, translationFailed: false, durationMs: 1000, preserveAudio: true)
    let local = try DirectHistoryWinner.commit(store.record(jobId: localID)!, authority: authority, transferIDs: [])!
    let localRow = try JSONSerialization.jsonObject(with: local.payload!) as! [String: Any]
    precondition(localRow["provider"] as? String == "local" && localRow["localOnly"] as? Bool == true,
                 "The local winner lost its local-only route")
    precondition((localRow["run"] as? [String: Any])?["speechModel"] as? String == "parakeet-v2",
                 "The History row lost the model that ran locally")
    var privateDeliveries: [Bool] = []
    try DirectHistoryWinner.deliver(takeID: localID, version: local.version, authority: authority,
                                    ownerIsCurrent: { true }) { _, _, _, localOnly in
      privateDeliveries.append(localOnly)
    }
    precondition(privateDeliveries == [true], "A local winner reached the keyboard without its local-only decision")
    let silentID = "1795005602000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    _ = try authority.createTake(id: silentID)
    try authority.bindAttemptProvider(takeID: silentID, ordinal: 0, provider: .cloud)
    try authority.declareUnits(takeID: silentID, ordinal: 0, units: ["whole"])
    try authority.admit(takeID: silentID, ordinal: 0, transferID: "silent-transfer", unit: "whole") {}
    do {
      _ = try DirectHistoryWinner.silence(takeID: silentID, local: false, authority: authority)
      preconditionFailure("Unfinished Cloud audio became silence")
    } catch TakeAuthority.AuthorityError.blocked {}
    let silenceBody = Data("{\"code\":\"NO_SPEECH_DETECTED\"}".utf8)
    let silenceCompletion = try JSONSerialization.data(withJSONObject: ["status": 422, "body": silenceBody.base64EncodedString()])
    try authority.retainCompletion(takeID: silentID, ordinal: 0, transferID: "silent-transfer", completion: silenceCompletion)
    let silent = try DirectHistoryWinner.silence(takeID: silentID, local: false, authority: authority)
    precondition(silent?.silent == true && silent?.ordinal == 0, "A confirmed whole Cloud take did not settle as silence")
    let localSilentID = "1795005603000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    _ = try authority.createTake(id: localSilentID)
    let localSilent = try DirectHistoryWinner.silence(takeID: localSilentID, local: true, authority: authority)
    precondition(localSilent?.silent == true, "A silent local take did not settle")
    func commitLocalWinner(_ takeID: String) throws -> String {
      _ = try authority.createTake(id: takeID)
      try store.begin(jobId: takeID, userId: "account-1", documentID: document, tone: "raw", engine: "parakeet-v2",
                      translationTarget: nil, translationLabel: nil)
      try store.complete(jobId: takeID, text: "latest note", originalText: "latest note", cleanupApplied: nil,
                         translatedTo: nil, translationFailed: false, durationMs: 1000, preserveAudio: true)
      return try DirectHistoryWinner.commit(store.record(jobId: takeID)!, authority: authority, transferIDs: [])!.version
    }
    // Both takes below are the newest unclaimed winner when delivered, so only Clear can refuse the second.
    let controlID = "1795005604000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    let controlVersion = try commitLocalWinner(controlID)
    var controlInserted: [String] = []
    try DirectHistoryWinner.deliver(takeID: controlID, version: controlVersion, authority: authority,
                                    ownerIsCurrent: { true }) { text, _, _, _ in controlInserted.append(text) }
    precondition(controlInserted == ["latest note"], "The latest unclaimed winner was not deliverable before Clear")
    let clearedID = "1795005605000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
    let clearedVersion = try commitLocalWinner(clearedID)
    try authority.clear(verifiedActiveTakeID: nil)
    do {
      try DirectHistoryWinner.deliver(takeID: clearedID, version: clearedVersion, authority: authority,
                                      ownerIsCurrent: { true }) { text, _, _, _ in inserted.append(text) }
      preconditionFailure("A cleared latest unclaimed direct result was inserted")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try DirectHistoryWinner.deliver(takeID: localID, version: local.version, authority: authority,
                                      ownerIsCurrent: { true }) { text, _, _, _ in inserted.append(text) }
      preconditionFailure("A cleared direct result was inserted")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(inserted == ["Send the report tomorrow."])
    print("PASS: direct winner retains both texts and claims one exact-owner insertion")
  }
}
