import Foundation

private final class RefusedCaptureSyncDefaults: UserDefaults {
  var reads = 0
  override func synchronize() -> Bool {
    reads += 1
    return reads == 1 ? false : super.synchronize()
  }
}

private final class RefusedCaptureOwnerDefaults: UserDefaults {
  override func set(_ value: Any?, forKey key: String) {
    if key != "keyboard_recording_job_id" { super.set(value, forKey: key) }
  }
}

private final class ChangedCaptureDefaults: UserDefaults {
  var reads = 0
  var refuseSecondSync = false
  override func synchronize() -> Bool {
    reads += 1
    if reads == 2 {
      if refuseSecondSync { return false }
      super.set("newer-keyboard-capture", forKey: "keyboard_recording_job_id")
    }
    return super.synchronize()
  }
}

@main
struct TakeAuthorityTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let markers = directory.appendingPathComponent("legacy-markers")
    try FileManager.default.createDirectory(at: markers, withIntermediateDirectories: true)
    let legacyAuthority = TakeAuthority(journal: TakeJournal(directory: markers))
    let cutoff = markers.appendingPathComponent("group.example.keyboard_cleared_before")
    let cancelled = markers.appendingPathComponent("group.example.keyboard_cancel_job_id")
    try "1700000001000,1700000000000-active".write(to: cutoff, atomically: true, encoding: .utf8)
    try "1700000002000-cancelled".write(to: cancelled, atomically: true, encoding: .utf8)
    var published = [String]()
    for id in ["1700000000000-old", "1700000000000-old-retry-1700000003000", "1700000002000-cancelled"] {
      do {
        try legacyAuthority.writeLegacyRecovery(takeID: id) { published.append(id) }
        preconditionFailure("A legacy Clear or Cancel marker did not fence its completion")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    try legacyAuthority.writeLegacyRecovery(takeID: "1700000000000-active") { published.append("active") }
    try legacyAuthority.writeLegacyRecovery(takeID: "1700000003000-new") { published.append("new") }
    precondition(published == ["active", "new"], "Legacy recovery did not preserve its exemption and newer take")
    let historicalIDs = ["1700000000000-old", "1700000000000-active", "1700000002000-cancelled", "1700000003000-new"]
    try legacyAuthority.coverDiscoveredLegacy { historicalIDs }
    let projected = try legacyAuthority.blockedTakeIDs()
    precondition(Set(projected) == Set(["1700000000000-old", "1700000002000-cancelled"]), "Historical markers did not fence History recovery")
    try FileManager.default.removeItem(at: cutoff)
    try FileManager.default.removeItem(at: cancelled)
    let restartedLegacy = TakeAuthority(journal: TakeJournal(directory: markers))
    for id in ["1700000000000-old", "1700000002000-cancelled"] {
      do {
        try restartedLegacy.writeLegacyRecovery(takeID: id) { published.append("unsafe") }
        preconditionFailure("A removed legacy marker made a covered result recoverable")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    try "unreadable".write(to: cutoff, atomically: true, encoding: .utf8)
    do {
      try legacyAuthority.writeLegacyRecovery(takeID: "1700000003000-new") { published.append("unsafe") }
      preconditionFailure("An unreadable legacy cutoff was accepted")
    } catch TakeJournal.JournalError.invalidRecord {}
    precondition(published == ["active", "new"])
    try FileManager.default.removeItem(at: markers)
    let outboxDirectory = directory.appendingPathComponent("direct-outbox-test")
    try FileManager.default.createDirectory(at: outboxDirectory, withIntermediateDirectories: true)
    let outboxAuthority = TakeAuthority(journal: TakeJournal(directory: outboxDirectory))
    _ = try outboxAuthority.createTake(id: "direct-take")
    let outbox = outboxDirectory.appendingPathComponent("direct-record.json")
    try outboxAuthority.writeDirectOutbox(takeID: "direct-take") { try Data("pending".utf8).write(to: outbox) }
    try outboxAuthority.clear(verifiedActiveTakeID: nil)
    do {
      try outboxAuthority.writeDirectOutbox(takeID: "direct-take") { try Data("completed".utf8).write(to: outbox) }
      preconditionFailure("A direct record was written after Clear")
    } catch TakeAuthority.AuthorityError.blocked {}
    let outboxAfterClear = try Data(contentsOf: outbox)
    precondition(outboxAfterClear == Data("pending".utf8))
    _ = try outboxAuthority.createTake(id: "direct-winner")
    _ = try outboxAuthority.recordVerdict(takeID: "direct-winner", ordinal: 0, verdict: .success(Data("text".utf8)))
    do {
      try outboxAuthority.writeDirectOutbox(takeID: "direct-winner") { try Data("replaced".utf8).write(to: outbox) }
      preconditionFailure("A direct record was written after the take settled")
    } catch TakeAuthority.AuthorityError.blocked {}
    let audioDirectory = directory.appendingPathComponent("audio-test")
    try FileManager.default.createDirectory(at: audioDirectory, withIntermediateDirectories: true)
    let collisionDirectory = directory.appendingPathComponent("audio-collision")
    try FileManager.default.createDirectory(at: collisionDirectory, withIntermediateDirectories: true)
    let collisionAuthority = TakeAuthority(journal: TakeJournal(directory: collisionDirectory))
    _ = try collisionAuthority.createTake(id: "original-job")
    _ = try collisionAuthority.createTake(id: "other-job")
    try collisionAuthority.retainAudio(takeID: "original-job", uri: "file:///old/cache/transcript-audio/original-job.m4a") {}
    var copiedConflictingAudio = false
    do {
      try collisionAuthority.retainAudio(takeID: "other-job", uri: "file:///new/cache/transcript-audio/ORIGINAL-JOB.m4a") {
        copiedConflictingAudio = true
      }
      preconditionFailure("Different takes accepted the same managed recording filename")
    } catch TakeAuthority.AuthorityError.invalidState {}
    precondition(!copiedConflictingAudio, "A conflicting recording was copied before its owner was checked")
    let proofDirectory = directory.appendingPathComponent("proof-test")
    let proofAudio = proofDirectory.appendingPathComponent("transcript-audio", isDirectory: true)
    try FileManager.default.createDirectory(at: proofAudio, withIntermediateDirectories: true)
    let proofFile = proofAudio.appendingPathComponent("1700000000000-abc.m4a")
    try Data("recording".utf8).write(to: proofFile)
    let proofAuthority = TakeAuthority(journal: TakeJournal(directory: proofDirectory))
    let proofID = "1700000000000-abc"
    _ = try proofAuthority.createTake(id: proofID)
    try proofAuthority.retainAudio(takeID: proofID, uri: proofFile.absoluteString) {}
    _ = try proofAuthority.recordVerdict(takeID: proofID, ordinal: 0, verdict: .success(Data("finished".utf8)))
    let proofWinner = try proofAuthority.winner(takeID: proofID)!
    try proofAuthority.acknowledgeHistory(takeID: proofID, version: proofWinner.version)
    let sourceDirectory = proofDirectory.appendingPathComponent("source-proof")
    try FileManager.default.createDirectory(at: sourceDirectory, withIntermediateDirectories: true)
    let sourceAuthority = TakeAuthority(journal: TakeJournal(directory: sourceDirectory))
    let sourcedID = "1700000000001-source"
    _ = try sourceAuthority.createTake(id: sourcedID)
    try sourceAuthority.retainAudio(takeID: sourcedID, uri: "file:///cache/transcript-audio/sourced.m4a", sourceURI: "file:///tmp/openwhispr_recording_shared.m4a") {}
    _ = try sourceAuthority.recordVerdict(takeID: sourcedID, ordinal: 0, verdict: .success(Data("finished".utf8)))
    let sourcedWinner = try sourceAuthority.winner(takeID: sourcedID)!
    try sourceAuthority.acknowledgeHistory(takeID: sourcedID, version: sourcedWinner.version)
    do {
      try sourceAuthority.beginAudioErasure(takeID: sourcedID, winnerVersion: sourcedWinner.version, historyRevision: "history-before", proof: { _, source, _, _ in
        guard source == nil else { throw TakeAuthority.AuthorityError.blocked }
        return [sourcedID]
      }, erase: { _, _ in
        preconditionFailure("An unproved source reached deletion")
      })
      preconditionFailure("An unproved source was admitted to recording erasure")
    } catch TakeAuthority.AuthorityError.blocked {}
    let silentDirectory = proofDirectory.appendingPathComponent("silent-proof")
    try FileManager.default.createDirectory(at: silentDirectory, withIntermediateDirectories: true)
    let silentAuthority = TakeAuthority(journal: TakeJournal(directory: silentDirectory))
    _ = try silentAuthority.createTake(id: "1700000000002-silent")
    try silentAuthority.retainAudio(takeID: "1700000000002-silent", uri: "file:///cache/transcript-audio/silent.m4a") {}
    try silentAuthority.bindAttemptProvider(takeID: "1700000000002-silent", ordinal: 0, provider: .local)
    _ = try silentAuthority.recordVerdict(takeID: "1700000000002-silent", ordinal: 0, verdict: .silence)
    let silentWinnerRecord = try silentAuthority.winner(takeID: "1700000000002-silent")!
    var silentErased = false
    try silentAuthority.beginAudioErasure(takeID: "1700000000002-silent", winnerVersion: silentWinnerRecord.version, historyRevision: "history-before",
                                          proof: { _, _, _, _ in ["1700000000002-silent"] }, erase: { _, _ in silentErased = true })
    precondition(silentErased, "A silent winner could not release its retained audio")
    // The proof sees the takes still in use, never the take whose own audio is being released.
    let liveDirectory = proofDirectory.appendingPathComponent("live-proof")
    try FileManager.default.createDirectory(at: liveDirectory, withIntermediateDirectories: true)
    let liveAuthority = TakeAuthority(journal: TakeJournal(directory: liveDirectory))
    _ = try liveAuthority.createTake(id: "1700000000006-winner")
    _ = try liveAuthority.createTake(id: "1700000000007-sibling")
    try liveAuthority.retainAudio(takeID: "1700000000006-winner", uri: "file:///cache/transcript-audio/winner.m4a") {}
    _ = try liveAuthority.recordVerdict(takeID: "1700000000006-winner", ordinal: 0, verdict: .success(Data("done".utf8)))
    let liveWinner = try liveAuthority.winner(takeID: "1700000000006-winner")!
    try liveAuthority.acknowledgeHistory(takeID: "1700000000006-winner", version: liveWinner.version)
    var seenLive: Set<String> = []
    try liveAuthority.beginAudioErasure(takeID: "1700000000006-winner", winnerVersion: liveWinner.version, historyRevision: "history-before",
                                        proof: { _, _, _, live in seenLive = live; return ["1700000000006-winner"] }, erase: { _, _ in })
    precondition(seenLive == ["1700000000007-sibling"], "The proof saw the released take as in use, or missed a live sibling")
    // A corrupted journal whose winner ordinal is out of range is invalid state, never a crash.
    let rangeDirectory = proofDirectory.appendingPathComponent("corrupt-proof")
    try FileManager.default.createDirectory(at: rangeDirectory, withIntermediateDirectories: true)
    let rangeJournal = TakeJournal(directory: rangeDirectory)
    let rangeAuthority = TakeAuthority(journal: rangeJournal)
    _ = try rangeAuthority.createTake(id: "1700000000003-range")
    try rangeAuthority.retainAudio(takeID: "1700000000003-range", uri: "file:///cache/transcript-audio/corrupt.m4a") {}
    try rangeJournal.transaction { record, write in
      var object = try JSONSerialization.jsonObject(with: record!.payload) as! [String: Any]
      var takes = object["takes"] as! [[String: Any]]
      takes[0]["winnerOrdinal"] = 99
      takes[0]["winnerVersion"] = "forged"
      takes[0]["audioErasureIntent"] = ["uri": "file:///cache/transcript-audio/corrupt.m4a", "historyRevision": "r", "referenceIDs": ["1700000000003-range"]]
      object["takes"] = takes
      try write(JSONSerialization.data(withJSONObject: object))
    }
    do {
      _ = try rangeAuthority.pendingErasures()
      preconditionFailure("A journal with an out-of-range winner was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    // A native take is never staged by a legacy record; a live take blocks source erasure.
    let stageDirectory = proofDirectory.appendingPathComponent("stage-proof")
    try FileManager.default.createDirectory(at: stageDirectory, withIntermediateDirectories: true)
    let stageAuthority = TakeAuthority(journal: TakeJournal(directory: stageDirectory))
    _ = try stageAuthority.createTake(id: "1700000000004-native")
    try stageAuthority.clear(verifiedActiveTakeID: nil)
    try stageAuthority.stageLegacyAudioErasure { [(id: "1700000000004-native", uri: "file:///cache/transcript-audio/native.m4a")] }
    let stagedNative = try stageAuthority.erasureAudio(takeID: "1700000000004-native")
    precondition(stagedNative == nil, "A legacy record staged audio onto a native take")
    _ = try stageAuthority.createTake(id: "1700000000005-live")
    do {
      try stageAuthority.eraseCoveredSource(takeID: "1700000000005-live", proof: { _, _, _ in }, erase: { _ in
        preconditionFailure("A live take's source reached deletion")
      })
      preconditionFailure("A live take's source was admitted to erasure")
    } catch TakeAuthority.AuthorityError.blocked {}
    enum InterruptedErasure: Error { case interrupted }
    do {
      try proofAuthority.beginAudioErasure(takeID: proofID, winnerVersion: proofWinner.version, historyRevision: "history-before", proof: { _, _, refs, _ in
        refs.map(\.id)
      }, erase: { uri, _ in
        try FileManager.default.removeItem(at: URL(string: uri)!)
        throw InterruptedErasure.interrupted
      })
      preconditionFailure("The simulated interruption did not occur")
    } catch InterruptedErasure.interrupted {}
    let proofAfterRestart = TakeAuthority(journal: TakeJournal(directory: proofDirectory))
    let keptIntentAudio = try proofAfterRestart.retainedAudio(takeID: proofID)
    precondition(keptIntentAudio == proofFile.absoluteString, "An interrupted deletion lost its durable intent")
    try proofAfterRestart.clear(verifiedActiveTakeID: nil)
    do {
      try proofAfterRestart.confirmErasure(takeID: proofID) { true }
      preconditionFailure("Clear retired an unfinished recording erasure intent")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try proofAfterRestart.finishAudioErasure(takeID: proofID, historyRevision: "history-after", proof: { _, _, refs, _ in
        refs.map(\.id) + ["another-owner"]
      }, retire: { _, _ in preconditionFailure("A new owner was retired") }, verifyAbsent: { _, _ in true })
      preconditionFailure("A new recording reference was accepted after deletion")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try proofAfterRestart.finishAudioErasure(takeID: proofID, historyRevision: "history-after", proof: { _, _, refs, _ in refs.map(\.id) },
                                             retire: { _, _ in preconditionFailure("An unverified deletion was retired") },
                                             verifyAbsent: { _, _ in false })
      preconditionFailure("An unverified deletion was accepted")
    } catch TakeAuthority.AuthorityError.blocked {}
    var retiredIDs: [String] = []
    try proofAfterRestart.finishAudioErasure(takeID: proofID, historyRevision: "history-after", proof: { _, _, refs, _ in
      refs.map(\.id)
    }, retire: { ids, revision in
      precondition(revision == "history-after")
      retiredIDs = ids
    }, verifyAbsent: { uri, _ in !FileManager.default.fileExists(atPath: URL(string: uri)!.path) })
    let finishedAudio = try proofAfterRestart.erasureAudio(takeID: proofID)
    precondition(retiredIDs == [proofID] && finishedAudio == nil, "Verified erasure did not finish after relaunch")
    try proofAfterRestart.confirmErasure(takeID: proofID) { true }
    let audioAuthority = TakeAuthority(journal: TakeJournal(directory: audioDirectory))
    _ = try audioAuthority.createTake(id: "audio-take")
    enum CopyFailure: Error { case refused }
    do {
      try audioAuthority.retainAudio(takeID: "audio-take", uri: "file:///cache/audio-take.m4a") { throw CopyFailure.refused }
      preconditionFailure("A refused audio copy succeeded")
    } catch CopyFailure.refused {}
    let reopenedAudio = TakeAuthority(journal: TakeJournal(directory: audioDirectory))
    let retained = try reopenedAudio.retainedAudio(takeID: "audio-take")
    precondition(retained == "file:///cache/audio-take.m4a", "The audio identity must commit before copying")
    var audioCopies = 0
    try reopenedAudio.retainAudio(takeID: "audio-take", uri: "file:///cache/audio-take.m4a") { audioCopies += 1 }
    try reopenedAudio.clear(verifiedActiveTakeID: nil)
    do {
      try reopenedAudio.retainAudio(takeID: "audio-take", uri: "file:///cache/audio-take.m4a") { audioCopies += 1 }
      preconditionFailure("Clear permitted a new audio copy")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(audioCopies == 1)
    let erasureAudio = try reopenedAudio.erasureAudio(takeID: "audio-take")
    precondition(erasureAudio == "file:///cache/audio-take.m4a")
    try reopenedAudio.confirmErasure(takeID: "audio-take", verifyAbsent: { true })
    do {
      _ = try reopenedAudio.erasureAudio(takeID: "audio-take")
      preconditionFailure("Completed erasure retained its audio identity")
    } catch TakeAuthority.AuthorityError.blocked {}

    let scrubDirectory = directory.appendingPathComponent("clear-payload")
    try FileManager.default.createDirectory(at: scrubDirectory, withIntermediateDirectories: true)
    let scrubJournal = TakeJournal(directory: scrubDirectory)
    let scrubAuthority = TakeAuthority(journal: scrubJournal)
    _ = try scrubAuthority.createTake(id: "clear-payload")
    try scrubAuthority.bindContext(takeID: "clear-payload", context: Data("private context".utf8))
    try scrubAuthority.bindAttemptProvider(takeID: "clear-payload", ordinal: 0, provider: .cloud)
    try scrubAuthority.declareUnits(takeID: "clear-payload", ordinal: 0, units: ["whole"])
    try scrubAuthority.admit(takeID: "clear-payload", ordinal: 0, transferID: "transfer-before-clear", unit: "whole", purpose: .cloudTranscribe) {}
    let privateResponse = try JSONSerialization.data(withJSONObject: ["status": 200, "body": Data("{\"text\":\"private response\"}".utf8).base64EncodedString()])
    try scrubAuthority.retainCompletion(takeID: "clear-payload", ordinal: 0, transferID: "transfer-before-clear", completion: privateResponse)
    let privateTranscript = Data(String(repeating: "private transcript ", count: 3000).utf8)
    do {
      _ = try scrubAuthority.recordVerdict(takeID: "clear-payload", ordinal: 0, verdict: .success(privateTranscript))
      preconditionFailure("A remote success bypassed its completion identity")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try scrubAuthority.recordRecoveredSuccess(takeID: "clear-payload", ordinal: 0, transferIDs: ["transfer-before-clear"], payload: privateTranscript)
    let databaseURL = scrubDirectory.appendingPathComponent("take-journal.sqlite")
    let encodedTranscript = Data(privateTranscript.base64EncodedString().prefix(512).utf8)
    let databaseBeforeErasure = try Data(contentsOf: databaseURL)
    precondition(databaseBeforeErasure.range(of: encodedTranscript) != nil)
    try scrubAuthority.clear(verifiedActiveTakeID: nil)
    do {
      try scrubAuthority.confirmErasure(takeID: "clear-payload", verifyAbsent: { false })
      preconditionFailure("Erasure completed while a file remained")
    } catch TakeAuthority.AuthorityError.blocked {}
    try scrubAuthority.confirmErasure(takeID: "clear-payload", verifyAbsent: { true })
    let scrubbed = try scrubJournal.transaction { record, _ in
      try JSONDecoder().decode(TakeAuthority.State.self, from: record!.payload).takes[0]
    }
    precondition(scrubbed.context == nil && scrubbed.winnerOrdinal == nil && scrubbed.winnerVersion == nil)
    precondition(scrubbed.attempts[0].verdictPayload == nil && scrubbed.attempts[0].transfers[0].completion == nil,
                 "Confirmed Clear must remove retained transcript and response payloads")
    precondition(scrubbed.attempts[0].transfers[0].id == "transfer-before-clear", "The transfer identity must remain fenced")
    let databaseAfterErasure = try Data(contentsOf: databaseURL)
    precondition(databaseAfterErasure.range(of: encodedTranscript) == nil, "Confirmed erasure left the old transcript in the SQLite file")

    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    let fallbackDirectory = directory.appendingPathComponent("fallback")
    try FileManager.default.createDirectory(at: fallbackDirectory, withIntermediateDirectories: true)
    let fallbackAuthority = TakeAuthority(journal: TakeJournal(directory: fallbackDirectory))
    _ = try fallbackAuthority.createTake(id: "app-fallback")
    let fallbackContext = Data("{\"provider\":\"cloud\",\"consented\":true}".utf8)
    let fallbackOrdinal = try fallbackAuthority.registerRetry(takeID: "app-fallback", context: fallbackContext)
    let restoredFallback = try TakeAuthority(journal: TakeJournal(directory: fallbackDirectory)).recoveryAttempts(takeID: "app-fallback")
    precondition(fallbackOrdinal == 1 && restoredFallback[1].context == fallbackContext, "An explicit retry route survives restart")
    do {
      _ = try fallbackAuthority.registerRetry(takeID: "app-fallback", context: Data())
      preconditionFailure("Empty retry context was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try fallbackAuthority.clear(verifiedActiveTakeID: nil)
    try fallbackAuthority.confirmErasure(takeID: "app-fallback", verifyAbsent: { true })
    try TakeJournal(directory: fallbackDirectory).transaction { record, _ in
      guard let record else { preconditionFailure("Missing cleared journal") }
      let state = try JSONDecoder().decode(TakeAuthority.State.self, from: record.payload)
      precondition(state.takes[0].attempts[1].context == nil, "Clear scrubs retry settings after erasure")
    }
    let birth = try authority.createTake(id: "keyboard-take-42")
    let retry = try authority.registerRetry(takeID: "keyboard-take-42")
    precondition(birth == 1 && retry == 1)
    var sends = 0
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "unmanifested", unit: "whole") { sends += 1 }
      preconditionFailure("A transfer without a manifest was admitted")
    } catch TakeAuthority.AuthorityError.blocked {}
    try authority.declareUnits(takeID: "keyboard-take-42", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try authority.declareUnits(takeID: "keyboard-take-42", ordinal: 1, units: ["whole"])
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "invalid-fused-chunk", unit: "chunk-0", purpose: .cloudFused) { sends += 1 }
      preconditionFailure("A fused upload cannot be a chunk")
    } catch TakeAuthority.AuthorityError.invalidState {}
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "invalid-provider", unit: "chunk-0", purpose: .providerTranscribe) { sends += 1 }
      preconditionFailure("A Cloud upload cannot carry own-key provider purpose")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try authority.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "retry-1-whole", unit: "whole", purpose: .cloudFused) { sends += 1 }
    precondition(sends == 1, "The approved ordering permits Retry to run while the original is unresolved")
    try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-0", unit: "chunk-0", purpose: .cloudTranscribe) { sends += 1 }
    try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-1", unit: "chunk-1") { sends += 1 }
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "duplicate-chunk-0", unit: "chunk-0") { sends += 1 }
      preconditionFailure("A duplicate chunk was admitted")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    precondition(sends == 3)
    let completion = Data("{\"text\":\"we met monday\"}".utf8)
    try authority.retainCompletion(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-0", completion: completion)
    try TakeAuthority(journal: TakeJournal(directory: directory)).retainCompletion(
      takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-0", completion: completion
    )
    let recovery = try TakeAuthority(journal: TakeJournal(directory: directory)).recoveryAttempts(takeID: "keyboard-take-42")
    precondition(recovery.map(\.ordinal) == [0, 1])
    precondition(recovery[0].expectedUnits == ["chunk-0", "chunk-1"])
    precondition(recovery[0].transfers.map(\.transferID) == ["original-chunk-0", "original-chunk-1"])
    precondition(recovery[0].transfers.map(\.completed) == [true, false])
    precondition(recovery[0].transfers.map(\.purpose) == [.cloudTranscribe, nil])
    precondition(recovery[1].transfers.map(\.transferID) == ["retry-1-whole"])
    precondition(recovery[1].transfers[0].purpose == .cloudFused)
    do {
      try authority.retainCompletion(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-0", completion: Data("different".utf8))
      preconditionFailure("A duplicate completion replaced its original")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try journal.transaction { record, save in
      guard let record else { preconditionFailure("Take was not stored") }
      var state = try JSONDecoder().decode(TakeAuthority.State.self, from: record.payload)
      precondition(state.takes[0].attempts[0].transfers.map(\.id) == ["original-chunk-0", "original-chunk-1"])
      precondition(state.takes[0].attempts[0].transfers[0].completion == completion)
      state.takes[0].attempts[0].state = .failed
      try save(JSONEncoder().encode(state))
    }
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "retry-1-repeat", unit: "whole") { sends += 1 }
      preconditionFailure("An admitted Retry was sent twice")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    precondition(sends == 3)

    _ = try authority.createTake(id: "meeting-note-43")
    let firstRetry = try authority.registerRetry(takeID: "meeting-note-43")
    let secondRetry = try authority.registerRetry(takeID: "meeting-note-43")
    let corrected = Data("{\"raw\":\"we met monday\",\"text\":\"We met Monday.\"}".utf8)
    try authority.bindAttemptProvider(takeID: "meeting-note-43", ordinal: firstRetry, provider: .local)
    let later = try authority.recordVerdict(takeID: "meeting-note-43", ordinal: secondRetry, verdict: .success(corrected))
    let earlier = try authority.recordVerdict(takeID: "meeting-note-43", ordinal: firstRetry, verdict: .silence)
    precondition(later == nil && earlier == nil, "Both later results must wait for the original")
    let winner = try authority.recordVerdict(takeID: "meeting-note-43", ordinal: 0, verdict: .failure)
    precondition(winner == firstRetry, "The earlier silence must win over a later success")
    try journal.transaction { record, _ in
      let state = try JSONDecoder().decode(TakeAuthority.State.self, from: record!.payload)
      let take = state.takes.first(where: { $0.id == "meeting-note-43" })!
      precondition(take.winnerOrdinal == firstRetry)
      precondition(take.attempts[secondRetry].verdictPayload == corrected)
    }

    _ = try authority.createTake(id: "keyboard-take-44")
    let retry44 = try authority.registerRetry(takeID: "keyboard-take-44")
    let held = try authority.recordVerdict(takeID: "keyboard-take-44", ordinal: retry44, verdict: .success(corrected))
    let released = try authority.recordVerdict(takeID: "keyboard-take-44", ordinal: 0, verdict: .failure)
    precondition(held == nil && released == retry44, "Original failure must release the provisional success")
    let savedWinner = try authority.winner(takeID: "keyboard-take-44")!
    precondition(savedWinner.payload == corrected && !savedWinner.historyAcknowledged)
    do {
      try authority.acknowledgeHistory(takeID: "keyboard-take-44", version: "another-version")
      preconditionFailure("History acknowledged a different winner")
    } catch TakeAuthority.AuthorityError.blocked {}
    try authority.acknowledgeHistory(takeID: "keyboard-take-44", version: savedWinner.version)
    try authority.acknowledgeHistory(takeID: "keyboard-take-44", version: savedWinner.version)
    let acknowledged = try TakeAuthority(journal: TakeJournal(directory: directory)).winner(takeID: "keyboard-take-44")!
    precondition(acknowledged.version == savedWinner.version && acknowledged.payload == corrected && acknowledged.historyAcknowledged)
    // Only Automatic's own continuation of the live capture may be inserted or copied; an ordinary Retry is History-only.
    for (id, continuation) in [("app-retry-winner", false), ("app-fallback-winner", true)] {
      _ = try authority.createTake(id: id)
      try authority.bindAttemptProvider(takeID: id, ordinal: 0, provider: .cloud)
      _ = try authority.recordVerdict(takeID: id, ordinal: 0, verdict: .failure)
      let second = try authority.registerRetry(takeID: id, continuation: continuation)
      _ = try authority.recordVerdict(takeID: id, ordinal: second, verdict: .success(corrected))
      let won = try authority.winner(takeID: id)!
      precondition(won.ordinal == 1, "The later attempt must win")
      var delivered: Data?
      do {
        try authority.claimInitialDelivery(takeID: id, version: won.version, ownerIsCurrent: { true }) { delivered = $0 }
        precondition(continuation && delivered == corrected, "An ordinary Retry winner was delivered")
      } catch TakeAuthority.AuthorityError.blocked {
        precondition(!continuation, "The automatic continuation was refused delivery")
      }
      var copied: Data?
      do {
        try authority.claimInitialCopy(takeID: id, version: won.version, ownerIsCurrent: { true }) { copied = $0 }
        precondition(continuation && copied == corrected, "An ordinary Retry winner was copied")
      } catch TakeAuthority.AuthorityError.blocked {
        precondition(!continuation, "The automatic continuation was refused its copy")
      }
    }

    // Insertion and copy are two guarded effects: the copy winning the race must not block insertion, nor the reverse.
    for (id, copyFirst) in [("effects-copy-first", true), ("effects-insert-first", false)] {
      _ = try authority.createTake(id: id)
      _ = try authority.recordVerdict(takeID: id, ordinal: 0, verdict: .success(corrected))
      let won = try authority.winner(takeID: id)!
      try authority.stageInitialDelivery(takeID: id, version: won.version, ownerIsCurrent: { true }) { _ in }
      var effects = [String]()
      for effect in copyFirst ? ["copy", "deliver"] : ["deliver", "copy"] {
        if effect == "copy" {
          try authority.claimInitialCopy(takeID: id, version: won.version, ownerIsCurrent: { true }) { _ in effects.append(effect) }
        } else {
          try authority.claimInitialDelivery(takeID: id, version: won.version, ownerIsCurrent: { true }) { _ in effects.append(effect) }
        }
      }
      precondition(effects.count == 2, "\(id) lost an effect to the other claim")
    }

    _ = try authority.createTake(id: "active-capture")
    try authority.clear(verifiedActiveTakeID: "active-capture")
    let relaunched = TakeAuthority(journal: TakeJournal(directory: directory))
    do {
      _ = try relaunched.winner(takeID: "keyboard-take-44")
      preconditionFailure("A covered winner returned after Clear")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.acknowledgeHistory(takeID: "keyboard-take-44", version: savedWinner.version)
      preconditionFailure("A covered winner was acknowledged")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try relaunched.recoveryAttempts(takeID: "keyboard-take-42")
      preconditionFailure("A covered take exposed its recovery attempts")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.retainCompletion(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-1", completion: completion)
      preconditionFailure("A covered completion survived Clear")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "after-clear", unit: "chunk-1") { sends += 1 }
      preconditionFailure("A covered Retry was admitted")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(sends == 3)
    _ = try relaunched.registerRetry(takeID: "active-capture")
    _ = try relaunched.createTake(id: "after-clear")
    _ = try relaunched.registerRetry(takeID: "after-clear")
    try relaunched.clear(verifiedActiveTakeID: nil)
    do {
      _ = try relaunched.registerRetry(takeID: "active-capture")
      preconditionFailure("A later Clear left the old exemption alive")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.clear(verifiedActiveTakeID: "keyboard-take-44")
      preconditionFailure("A later Clear resurrected a covered take")
    } catch TakeAuthority.AuthorityError.invalidState {}
    _ = try relaunched.createTake(id: "keyboard-copy-take")
    _ = try relaunched.recordVerdict(takeID: "keyboard-copy-take", ordinal: 0, verdict: .success(corrected))
    let copyWinner = try relaunched.winner(takeID: "keyboard-copy-take")!
    let baseline = TakeAuthority.PasteboardBaseline(changeCount: 42, continuity: "current-pasteboard-session")
    try relaunched.prepareDeferredCopy(takeID: "keyboard-copy-take", version: copyWinner.version, baseline: baseline)
    var copyWrites = 0
    let mismatched = try relaunched.claimDeferredCopy(takeID: "keyboard-copy-take", version: copyWinner.version,
      readBaseline: { TakeAuthority.PasteboardBaseline(changeCount: 43, continuity: "current-pasteboard-session") },
      write: { copyWrites += 1 })
    precondition(!mismatched && copyWrites == 0, "A changed pasteboard must not be overwritten")
    do {
      _ = try relaunched.claimDeferredCopy(takeID: "keyboard-copy-take", version: copyWinner.version,
        readBaseline: { baseline }, write: { copyWrites += 1 })
      preconditionFailure("A consumed copy claim replayed")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "new-copy-take")
    _ = try relaunched.recordVerdict(takeID: "new-copy-take", ordinal: 0, verdict: .success(corrected))
    let nextWinner = try relaunched.winner(takeID: "new-copy-take")!
    do {
      try relaunched.prepareDeferredCopy(takeID: "new-copy-take", version: nextWinner.version,
        baseline: TakeAuthority.PasteboardBaseline(changeCount: -1, continuity: ""))
      preconditionFailure("An invalid baseline created a copy obligation")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try relaunched.prepareDeferredCopy(takeID: "new-copy-take", version: nextWinner.version, baseline: baseline)
    let copied = try relaunched.claimDeferredCopy(takeID: "new-copy-take", version: nextWinner.version,
      readBaseline: { baseline }, write: { copyWrites += 1 })
    precondition(copied && copyWrites == 1, "An unchanged continuous baseline permits one copy")
    _ = try relaunched.createTake(id: "competing-completions")
    let competingRetry = try relaunched.registerRetry(takeID: "competing-completions")
    try relaunched.declareUnits(takeID: "competing-completions", ordinal: 0, units: ["whole"])
    try relaunched.declareUnits(takeID: "competing-completions", ordinal: competingRetry, units: ["whole"])
    try relaunched.admit(takeID: "competing-completions", ordinal: 0, transferID: "original-whole", unit: "whole", purpose: .cloudTranscribe) {}
    do {
      try relaunched.admit(takeID: "competing-completions", ordinal: competingRetry, transferID: "retry-whole", unit: "whole") {}
      preconditionFailure("A retry was sent while the original's delivery was unknown")
    } catch TakeAuthority.AuthorityError.blocked {}
    let originalCompletion = try JSONSerialization.data(withJSONObject: ["status": 200, "body": Data("{\"text\":\"we met monday\"}".utf8).base64EncodedString()])
    try relaunched.retainCompletion(takeID: "competing-completions", ordinal: 0, transferID: "original-whole", completion: originalCompletion)
    _ = try relaunched.recordRecoveredSuccess(takeID: "competing-completions", ordinal: 0, transferIDs: ["original-whole"], payload: corrected)
    do {
      try relaunched.retainCompletion(takeID: "competing-completions", ordinal: competingRetry, transferID: "retry-whole", completion: completion)
      preconditionFailure("A later completion returned after a winner committed")
    } catch TakeAuthority.AuthorityError.blocked {}

    func cloudCompletion(_ status: Int, _ body: String) throws -> Data {
      try JSONSerialization.data(withJSONObject: ["status": status, "body": Data(body.utf8).base64EncodedString()])
    }
    _ = try relaunched.createTake(id: "interrupted-local")
    try relaunched.bindAttemptProvider(takeID: "interrupted-local", ordinal: 0, provider: .local)
    let interruptedRetry = try relaunched.registerRetry(takeID: "interrupted-local")
    _ = try relaunched.recordVerdict(takeID: "interrupted-local", ordinal: interruptedRetry, verdict: .success(Data("retry".utf8)))
    let advanced = try relaunched.abandonInterruptedAttempt(takeID: "interrupted-local", ordinal: 0)
    precondition(advanced == interruptedRetry, "An abandoned local attempt did not release its retry")
    _ = try relaunched.createTake(id: "interrupted-middle")
    _ = try relaunched.registerRetry(takeID: "interrupted-middle")
    let laterInterruptedRetry = try relaunched.registerRetry(takeID: "interrupted-middle")
    _ = try relaunched.recordVerdict(takeID: "interrupted-middle", ordinal: laterInterruptedRetry, verdict: .success(Data("later".utf8)))
    let heldAfterAbandon = try relaunched.abandonInterruptedAttempt(takeID: "interrupted-middle", ordinal: 0)
    precondition(heldAfterAbandon == nil, "An abandoned original skipped a pending earlier retry")
    _ = try relaunched.createTake(id: "interrupted-cloud")
    try relaunched.bindAttemptProvider(takeID: "interrupted-cloud", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "interrupted-cloud", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "interrupted-cloud", ordinal: 0, transferID: "in-flight", unit: "chunk-0", purpose: .cloudTranscribe) {}
    do {
      _ = try relaunched.abandonInterruptedAttempt(takeID: "interrupted-cloud", ordinal: 0)
      preconditionFailure("An in-flight transfer was abandoned")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.retainCompletion(takeID: "interrupted-cloud", ordinal: 0, transferID: "in-flight", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    _ = try relaunched.abandonInterruptedAttempt(takeID: "interrupted-cloud", ordinal: 0)
    _ = try relaunched.createTake(id: "interrupted-unknown")
    try relaunched.bindAttemptProvider(takeID: "interrupted-unknown", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "interrupted-unknown", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "interrupted-unknown", ordinal: 0, transferID: "unknown-transfer", unit: "whole", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "interrupted-unknown", ordinal: 0, transferID: "unknown-transfer", completion: cloudCompletion(204, ""))
    do {
      _ = try relaunched.abandonInterruptedAttempt(takeID: "interrupted-unknown", ordinal: 0)
      preconditionFailure("An unclassified completion was abandoned")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "recovered-chunks")
    try relaunched.bindAttemptProvider(takeID: "recovered-chunks", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "recovered-chunks", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "recovered-chunks", ordinal: 0, transferID: "first", unit: "chunk-0", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "recovered-chunks", ordinal: 0, transferID: "first", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    do {
      _ = try relaunched.recordRecoveredSuccess(takeID: "recovered-chunks", ordinal: 0, transferIDs: ["first"], payload: Data("row".utf8))
      preconditionFailure("An incomplete manifest was settled")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.admit(takeID: "recovered-chunks", ordinal: 0, transferID: "second", unit: "chunk-1", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "recovered-chunks", ordinal: 0, transferID: "second", completion: cloudCompletion(200, "{\"text\":\"world\"}"))
    for invalid in [["second", "first"], ["first", "stale"]] {
      do {
        _ = try relaunched.recordRecoveredSuccess(takeID: "recovered-chunks", ordinal: 0, transferIDs: invalid, payload: Data("row".utf8))
        preconditionFailure("A different transfer inventory was settled")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    let recoveredOrdinal = try relaunched.recordRecoveredSuccess(takeID: "recovered-chunks", ordinal: 0, transferIDs: ["first", "second"], payload: Data("row".utf8))
    precondition(recoveredOrdinal == 0)
    let recoveredWinner = try relaunched.winner(takeID: "recovered-chunks")
    precondition(recoveredWinner?.payload == Data("row".utf8))
    _ = try relaunched.createTake(id: "recovered-silent")
    try relaunched.bindAttemptProvider(takeID: "recovered-silent", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "recovered-silent", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "recovered-silent", ordinal: 0, transferID: "silent-transfer", unit: "whole", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "recovered-silent", ordinal: 0, transferID: "silent-transfer", completion: cloudCompletion(422, "{\"code\":\"NO_SPEECH_DETECTED\"}"))
    do {
      _ = try relaunched.recordRecoveredSuccess(takeID: "recovered-silent", ordinal: 0, transferIDs: ["silent-transfer"], payload: Data("invented".utf8))
      preconditionFailure("A silent completion was settled as a recovered success")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "recovered-retry")
    let retryOrdinal = try relaunched.registerRetry(takeID: "recovered-retry")
    try relaunched.bindAttemptProvider(takeID: "recovered-retry", ordinal: retryOrdinal, provider: .cloud)
    try relaunched.declareUnits(takeID: "recovered-retry", ordinal: retryOrdinal, units: ["whole"])
    try relaunched.admit(takeID: "recovered-retry", ordinal: retryOrdinal, transferID: "retry-transfer", unit: "whole", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "recovered-retry", ordinal: retryOrdinal, transferID: "retry-transfer", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    let provisional = try relaunched.recordRecoveredSuccess(takeID: "recovered-retry", ordinal: retryOrdinal, transferIDs: ["retry-transfer"], payload: Data("later".utf8))
    precondition(provisional == nil, "A recovered Retry overtook its unresolved original")
    _ = try relaunched.recordVerdict(takeID: "recovered-retry", ordinal: 0, verdict: .failure)
    let retryWinner = try relaunched.winner(takeID: "recovered-retry")
    precondition(retryWinner?.payload == Data("later".utf8))
    _ = try relaunched.createTake(id: "recovered-covered")
    try relaunched.bindAttemptProvider(takeID: "recovered-covered", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "recovered-covered", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "recovered-covered", ordinal: 0, transferID: "covered-transfer", unit: "whole", purpose: .cloudTranscribe) {}
    try relaunched.retainCompletion(takeID: "recovered-covered", ordinal: 0, transferID: "covered-transfer", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    try relaunched.cancel(takeID: "recovered-covered")
    do {
      _ = try relaunched.recordRecoveredSuccess(takeID: "recovered-covered", ordinal: 0, transferIDs: ["covered-transfer"], payload: Data("row".utf8))
      preconditionFailure("A cancelled take was settled")
    } catch TakeAuthority.AuthorityError.blocked {}
    let clearRecoveryDirectory = directory.appendingPathComponent("recovery-clear")
    try FileManager.default.createDirectory(at: clearRecoveryDirectory, withIntermediateDirectories: true)
    let clearRecovery = TakeAuthority(journal: TakeJournal(directory: clearRecoveryDirectory))
    _ = try clearRecovery.createTake(id: "cleared-recovery")
    try clearRecovery.bindAttemptProvider(takeID: "cleared-recovery", ordinal: 0, provider: .cloud)
    try clearRecovery.declareUnits(takeID: "cleared-recovery", ordinal: 0, units: ["whole"])
    try clearRecovery.admit(takeID: "cleared-recovery", ordinal: 0, transferID: "clear-transfer", unit: "whole", purpose: .cloudTranscribe) {}
    try clearRecovery.retainCompletion(takeID: "cleared-recovery", ordinal: 0, transferID: "clear-transfer", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    try clearRecovery.clear(verifiedActiveTakeID: nil)
    do {
      _ = try clearRecovery.recordRecoveredSuccess(takeID: "cleared-recovery", ordinal: 0, transferIDs: ["clear-transfer"], payload: Data("row".utf8))
      preconditionFailure("A cleared take was settled")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "silent-meeting-upload")
    try relaunched.declareUnits(takeID: "silent-meeting-upload", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "silent-meeting-upload", ordinal: 0, transferID: "silent-0", unit: "chunk-0") {}
    try relaunched.retainCompletion(takeID: "silent-meeting-upload", ordinal: 0, transferID: "silent-0",
      completion: cloudCompletion(422, "{\"code\":\"NO_SPEECH_DETECTED\"}"))
    let partialDisposition = try relaunched.classifyCloud(takeID: "silent-meeting-upload", ordinal: 0)
    precondition(partialDisposition == .pending,
                 "One silent chunk cannot settle the recording")
    do {
      _ = try relaunched.recordVerdict(takeID: "silent-meeting-upload", ordinal: 0, verdict: .silence)
      preconditionFailure("A partial silent manifest settled the take")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.admit(takeID: "silent-meeting-upload", ordinal: 0, transferID: "silent-1", unit: "chunk-1") {}
    try relaunched.retainCompletion(takeID: "silent-meeting-upload", ordinal: 0, transferID: "silent-1",
      completion: cloudCompletion(422, "{\"error\":\"No speech detected\"}"))
    let silentDisposition = try relaunched.classifyCloud(takeID: "silent-meeting-upload", ordinal: 0)
    precondition(silentDisposition == .silence,
                 "Only a complete all-silent manifest is silence")
    let silentWinner = try relaunched.recordVerdict(takeID: "silent-meeting-upload", ordinal: 0, verdict: .silence)
    precondition(silentWinner == 0)
    _ = try relaunched.createTake(id: "mixed-meeting-upload")
    try relaunched.declareUnits(takeID: "mixed-meeting-upload", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "mixed-meeting-upload", ordinal: 0, transferID: "mixed-0", unit: "chunk-0") {}
    try relaunched.retainCompletion(takeID: "mixed-meeting-upload", ordinal: 0, transferID: "mixed-0",
      completion: cloudCompletion(422, "{\"code\":\"NO_SPEECH_DETECTED\"}"))
    try relaunched.admit(takeID: "mixed-meeting-upload", ordinal: 0, transferID: "mixed-1", unit: "chunk-1") {}
    try relaunched.retainCompletion(takeID: "mixed-meeting-upload", ordinal: 0, transferID: "mixed-1",
      completion: cloudCompletion(503, "{\"error\":\"Service unavailable\"}"))
    let mixedDisposition = try relaunched.classifyCloud(takeID: "mixed-meeting-upload", ordinal: 0)
    precondition(mixedDisposition == .failure,
                 "A fully completed mixed failure is not silence")
    do {
      _ = try relaunched.recordVerdict(takeID: "mixed-meeting-upload", ordinal: 0, verdict: .silence)
      preconditionFailure("A mixed failure settled as silence")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "cloud-confirmed-failure")
    try relaunched.bindAttemptProvider(takeID: "cloud-confirmed-failure", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "cloud-confirmed-failure", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "cloud-confirmed-failure", ordinal: 0, transferID: "failure-0", unit: "chunk-0") {}
    try relaunched.retainCompletion(takeID: "cloud-confirmed-failure", ordinal: 0, transferID: "failure-0", completion: cloudCompletion(503, "{}"))
    do {
      _ = try relaunched.recordVerdict(takeID: "cloud-confirmed-failure", ordinal: 0, verdict: .failure)
      preconditionFailure("A partially completed manifest was called a failure")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.admit(takeID: "cloud-confirmed-failure", ordinal: 0, transferID: "failure-1", unit: "chunk-1") {}
    try relaunched.retainCompletion(takeID: "cloud-confirmed-failure", ordinal: 0, transferID: "failure-1", completion: cloudCompletion(200, "{\"text\":\"Hello\"}"))
    let confirmedCloudFailure = try relaunched.classifyCloud(takeID: "cloud-confirmed-failure", ordinal: 0)
    precondition(confirmedCloudFailure == .failure, "A completed manifest with a failed unit did not report failure")
    _ = try relaunched.recordVerdict(takeID: "cloud-confirmed-failure", ordinal: 0, verdict: .failure)
    _ = try relaunched.createTake(id: "fallback-cloud")
    try relaunched.declareUnits(takeID: "fallback-cloud", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-original", unit: "whole") {}
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-cloud", ordinal: 0, sourceTransferID: "fallback-original", units: ["chunk-0", "chunk-1"])
      preconditionFailure("A fallback replaced a manifest before its original completed")
    } catch TakeAuthority.AuthorityError.blocked {}
    let unavailable = try cloudCompletion(501, "{\"error\":\"Not implemented\"}")
    try relaunched.retainCompletion(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-original", completion: unavailable)
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-cloud", ordinal: 0, sourceTransferID: "wrong-transfer", units: ["chunk-0", "chunk-1"])
      preconditionFailure("A fallback accepted a different source transfer")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-cloud", ordinal: 0, sourceTransferID: "fallback-original", units: ["chunk-0", "chunk-1"])
    } catch {
      preconditionFailure("An unavailable combined endpoint did not permit a fallback")
    }
    try journal.transaction { record, save in
      guard let record else { preconditionFailure("Fallback journal was not stored") }
      var state = try JSONDecoder().decode(TakeAuthority.State.self, from: record.payload)
      guard let index = state.takes.firstIndex(where: { $0.id == "fallback-cloud" }) else {
        preconditionFailure("Fallback take was not stored")
      }
      state.takes[index].attempts[0].previousFallbackTransfers = nil
      try save(JSONEncoder().encode(state))
    }
    let fallbackReopened = TakeAuthority(journal: TakeJournal(directory: directory))
    let retainedFallback: Data?
    do {
      retainedFallback = try fallbackReopened.completion(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-original")
    } catch {
      preconditionFailure("A previous whole fallback journal could not be reopened")
    }
    precondition(retainedFallback == unavailable, "Fallback discarded the original transfer completion")
    do {
      try fallbackReopened.replaceManifestAfterFallback(takeID: "fallback-cloud", ordinal: 0, sourceTransferID: "fallback-original", units: ["chunk-0", "chunk-1"])
    } catch {
      preconditionFailure("An already committed fallback was not idempotent after reopening")
    }
    do {
      try fallbackReopened.replaceManifestAfterFallback(takeID: "fallback-cloud", ordinal: 0, sourceTransferID: "wrong-transfer", units: ["chunk-0", "chunk-1"])
      preconditionFailure("A fallback accepted a different source transfer")
    } catch TakeAuthority.AuthorityError.blocked {}
    try fallbackReopened.admit(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-chunk-0", unit: "chunk-0") {}
    let fallbackRecovery = try fallbackReopened.recoveryAttempts(takeID: "fallback-cloud")
    precondition(fallbackRecovery[0].expectedUnits == ["chunk-0", "chunk-1"])
    precondition(fallbackRecovery[0].transfers.map(\.transferID) == ["fallback-chunk-0"])
    try fallbackReopened.admit(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-chunk-1", unit: "chunk-1") {}
    try fallbackReopened.retainCompletion(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-chunk-0", completion: cloudCompletion(422, "{\"error\":\"No speech detected\"}"))
    let incompleteFallback = try fallbackReopened.classifyCloud(takeID: "fallback-cloud", ordinal: 0)
    precondition(incompleteFallback == .pending, "A partial fallback manifest was classified as complete")
    try fallbackReopened.retainCompletion(takeID: "fallback-cloud", ordinal: 0, transferID: "fallback-chunk-1", completion: cloudCompletion(422, "{\"error\":\"No speech detected\"}"))
    let silentFallback = try fallbackReopened.classifyCloud(takeID: "fallback-cloud", ordinal: 0)
    precondition(silentFallback == .silence, "The completed fallback manifest did not classify as silence")
    _ = try fallbackReopened.recordVerdict(takeID: "fallback-cloud", ordinal: 0, verdict: .silence)

    _ = try relaunched.createTake(id: "fallback-whole")
    try relaunched.declareUnits(takeID: "fallback-whole", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "fallback-whole", ordinal: 0, transferID: "fused", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "fallback-whole", ordinal: 0, transferID: "fused", completion: unavailable)
    try relaunched.replaceManifestAfterFallback(takeID: "fallback-whole", ordinal: 0, sourceTransferID: "fused", units: ["whole"])
    try relaunched.admit(takeID: "fallback-whole", ordinal: 0, transferID: "compressed", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "fallback-whole", ordinal: 0, transferID: "compressed", completion: cloudCompletion(400, "{\"error\":\"Unsupported audio format\"}"))
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-whole", ordinal: 0, sourceTransferID: "compressed", units: ["whole"])
    } catch {
      preconditionFailure("An unsupported audio format did not permit a fallback")
    }
    try relaunched.admit(takeID: "fallback-whole", ordinal: 0, transferID: "wav", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "fallback-whole", ordinal: 0, transferID: "wav", completion: cloudCompletion(200, "{\"text\":\"Hello world.\"}"))
    let wholeFallback = try relaunched.classifyCloud(takeID: "fallback-whole", ordinal: 0)
    precondition(wholeFallback == .needsProcessing, "The current whole fallback did not replace the prior rejection")

    _ = try relaunched.createTake(id: "fallback-chunks")
    try relaunched.declareUnits(takeID: "fallback-chunks", ordinal: 0, units: ["chunk-0", "chunk-1", "chunk-2"])
    try relaunched.admit(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-rejected", unit: "chunk-0") {}
    try relaunched.admit(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-in-flight", unit: "chunk-1") {}
    let unsupported = try cloudCompletion(400, "{\"error\":\"Unsupported audio format\"}")
    try relaunched.retainCompletion(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-rejected", completion: unsupported)
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-chunks", ordinal: 0, sourceTransferID: "chunk-rejected", units: ["whole"])
      preconditionFailure("A chunk fallback started while another chunk was in flight")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.retainCompletion(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-in-flight", completion: cloudCompletion(200, "{\"text\":\"Hello.\"}"))
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-chunks", ordinal: 0, sourceTransferID: "chunk-in-flight", units: ["whole"])
      preconditionFailure("A chunk fallback accepted the wrong source transfer")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "fallback-chunks", ordinal: 0, sourceTransferID: "chunk-rejected", units: ["whole"])
    } catch {
      preconditionFailure("A completed chunk fallback was refused")
    }
    let chunkFallbackReopened = TakeAuthority(journal: TakeJournal(directory: directory))
    do {
      try chunkFallbackReopened.replaceManifestAfterFallback(takeID: "fallback-chunks", ordinal: 0, sourceTransferID: "chunk-rejected", units: ["whole"])
    } catch {
      preconditionFailure("A committed chunk fallback was not idempotent after reopening")
    }
    let retainedChunk = try chunkFallbackReopened.completion(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-rejected")
    precondition(retainedChunk == unsupported, "The chunk fallback lost its exact rejection")
    try chunkFallbackReopened.admit(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-fallback-whole", unit: "whole") {}
    try chunkFallbackReopened.retainCompletion(takeID: "fallback-chunks", ordinal: 0, transferID: "chunk-fallback-whole", completion: cloudCompletion(200, "{\"text\":\"Hello world.\"}"))
    let chunkFallbackResult = try chunkFallbackReopened.classifyCloud(takeID: "fallback-chunks", ordinal: 0)
    precondition(chunkFallbackResult == .needsProcessing, "Chunk fallback did not classify its replacement upload")

    _ = try relaunched.createTake(id: "chunk-auth-refusal")
    try relaunched.declareUnits(takeID: "chunk-auth-refusal", ordinal: 0, units: ["chunk-0", "chunk-1"])
    try relaunched.admit(takeID: "chunk-auth-refusal", ordinal: 0, transferID: "chunk-format", unit: "chunk-0") {}
    try relaunched.admit(takeID: "chunk-auth-refusal", ordinal: 0, transferID: "chunk-auth", unit: "chunk-1") {}
    try relaunched.retainCompletion(takeID: "chunk-auth-refusal", ordinal: 0, transferID: "chunk-format", completion: unsupported)
    try relaunched.retainCompletion(takeID: "chunk-auth-refusal", ordinal: 0, transferID: "chunk-auth", completion: cloudCompletion(401, "{\"error\":\"Unauthorized\"}"))
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "chunk-auth-refusal", ordinal: 0, sourceTransferID: "chunk-format", units: ["whole"])
      preconditionFailure("A chunk fallback ignored another chunk's authentication refusal")
    } catch TakeAuthority.AuthorityError.blocked {}

    _ = try relaunched.createTake(id: "unclassified-silence")
    do {
      _ = try relaunched.recordVerdict(takeID: "unclassified-silence", ordinal: 0, verdict: .silence)
      preconditionFailure("An unclassified silence settled without a provider or manifest")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.bindAttemptProvider(takeID: "unclassified-silence", ordinal: 0, provider: .cloud)
    do {
      _ = try relaunched.recordVerdict(takeID: "unclassified-silence", ordinal: 0, verdict: .silence)
      preconditionFailure("An app-observed Cloud silence settled without a manifest")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.bindAttemptProvider(takeID: "unclassified-silence", ordinal: 0, provider: .local)
      preconditionFailure("A Cloud attempt was relabeled as local to settle silence")
    } catch TakeAuthority.AuthorityError.invalidState {}
    _ = try relaunched.createTake(id: "provider-silence")
    try relaunched.bindAttemptProvider(takeID: "provider-silence", ordinal: 0, provider: .byok)
    let providerReopened = TakeAuthority(journal: TakeJournal(directory: directory))
    do {
      _ = try providerReopened.recordVerdict(takeID: "provider-silence", ordinal: 0, verdict: .silence)
      preconditionFailure("A provider silence settled without a whole-file completion")
    } catch TakeAuthority.AuthorityError.blocked {}
    func providerCompletion(_ status: Int, _ body: String) throws -> Data {
      try JSONSerialization.data(withJSONObject: ["version": 1, "status": status, "body": body])
    }
    try providerReopened.declareUnits(takeID: "provider-silence", ordinal: 0, units: ["whole"])
    try providerReopened.admit(takeID: "provider-silence", ordinal: 0, transferID: "provider-silent-whole", unit: "whole") {}
    let pendingProvider = try providerReopened.classifyProvider(takeID: "provider-silence", ordinal: 0)
    precondition(pendingProvider == .pending, "A provider transfer with no completion was not pending")
    try providerReopened.retainCompletion(takeID: "provider-silence", ordinal: 0, transferID: "provider-silent-whole",
      completion: providerCompletion(200, "{\"text\":\" \\n\\uFEFF\"}"))
    let silentProviderReopened = TakeAuthority(journal: TakeJournal(directory: directory))
    let silentProvider = try silentProviderReopened.classifyProvider(takeID: "provider-silence", ordinal: 0)
    precondition(silentProvider == .silence, "A whole-file provider response containing only JavaScript-trim whitespace was not silent")
    let providerWinner = try silentProviderReopened.recordVerdict(takeID: "provider-silence", ordinal: 0, verdict: .silence)
    precondition(providerWinner == 0, "A proven provider silence did not survive reopen")

    for (name, status, body, expected) in [
      ("spoken", 200, "{\"text\":\"Hello world.\"}", TakeAuthority.CloudDisposition.needsProcessing),
      ("not-js-whitespace", 200, "{\"text\":\"\\u0085\"}", .needsProcessing),
      ("unauthorized", 401, "{\"text\":\"\"}", .failure),
      ("no-content", 204, "{\"text\":\"\"}", .unclassified),
      ("reset-content", 205, "{\"text\":\"\"}", .unclassified),
      ("malformed", 200, "{\"text\":null}", .unclassified),
      ("duplicate-text", 200, "{\"text\":\"\",\"text\":\"Speech\"}", .unclassified),
      ("escaped-duplicate-text", 200, "{\"text\":\"\",\"te\\u0078t\":\"Speech\"}", .unclassified),
    ] {
      let takeID = "provider-classification-\(name)"
      _ = try relaunched.createTake(id: takeID)
      try relaunched.bindAttemptProvider(takeID: takeID, ordinal: 0, provider: .byok)
      try relaunched.declareUnits(takeID: takeID, ordinal: 0, units: ["whole"])
      try relaunched.admit(takeID: takeID, ordinal: 0, transferID: name, unit: "whole") {}
      try relaunched.retainCompletion(takeID: takeID, ordinal: 0, transferID: name, completion: providerCompletion(status, body))
      let actual = try relaunched.classifyProvider(takeID: takeID, ordinal: 0)
      precondition(actual == expected, "Provider classification was wrong for \(name)")
      do {
        _ = try relaunched.recordVerdict(takeID: takeID, ordinal: 0, verdict: .silence)
        preconditionFailure("A \(name) provider result was accepted as silence")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    _ = try relaunched.createTake(id: "provider-confirmed-failure")
    try relaunched.bindAttemptProvider(takeID: "provider-confirmed-failure", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "provider-confirmed-failure", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "provider-confirmed-failure", ordinal: 0, transferID: "provider-failure", unit: "whole") {}
    do {
      _ = try relaunched.registerRetry(takeID: "provider-confirmed-failure")
      preconditionFailure("A retry was registered while the provider's delivery was unknown")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try relaunched.recordVerdict(takeID: "provider-confirmed-failure", ordinal: 0, verdict: .failure)
      preconditionFailure("An unresolved provider transfer was called a failure")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.retainCompletion(takeID: "provider-confirmed-failure", ordinal: 0, transferID: "provider-failure", completion: providerCompletion(401, "{}"))
    let failureRetry = try relaunched.registerRetry(takeID: "provider-confirmed-failure")
    _ = try relaunched.recordVerdict(takeID: "provider-confirmed-failure", ordinal: failureRetry, verdict: .success(corrected))
    let releasedFailure = try relaunched.recordVerdict(takeID: "provider-confirmed-failure", ordinal: 0, verdict: .failure)
    precondition(releasedFailure == failureRetry, "A confirmed provider failure did not release the next attempt")
    _ = try relaunched.createTake(id: "provider-version")
    try relaunched.bindAttemptProvider(takeID: "provider-version", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "provider-version", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "provider-version", ordinal: 0, transferID: "new-version", unit: "whole") {}
    let unknownEnvelope = try JSONSerialization.data(withJSONObject: ["version": 2, "status": 200, "body": "{\"text\":\"\"}"])
    try relaunched.retainCompletion(takeID: "provider-version", ordinal: 0, transferID: "new-version", completion: unknownEnvelope)
    let versionResult = try relaunched.classifyProvider(takeID: "provider-version", ordinal: 0)
    precondition(versionResult == .unclassified, "An unknown provider completion version was classified as silence")
    _ = try relaunched.createTake(id: "provider-wrong-route")
    try relaunched.bindAttemptProvider(takeID: "provider-wrong-route", ordinal: 0, provider: .cloud)
    try relaunched.declareUnits(takeID: "provider-wrong-route", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "provider-wrong-route", ordinal: 0, transferID: "cloud-result", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "provider-wrong-route", ordinal: 0, transferID: "cloud-result",
      completion: providerCompletion(200, "{\"text\":\"\"}"))
    let wrongRoute = try relaunched.classifyProvider(takeID: "provider-wrong-route", ordinal: 0)
    precondition(wrongRoute == .unclassified, "A Cloud attempt was classified as provider silence")

    _ = try relaunched.createTake(id: "ordered-provider-silence")
    let silentRetry = try relaunched.registerRetry(takeID: "ordered-provider-silence")
    let laterRetry = try relaunched.registerRetry(takeID: "ordered-provider-silence")
    try relaunched.bindAttemptProvider(takeID: "ordered-provider-silence", ordinal: silentRetry, provider: .byok)
    try relaunched.declareUnits(takeID: "ordered-provider-silence", ordinal: silentRetry, units: ["whole"])
    try relaunched.admit(takeID: "ordered-provider-silence", ordinal: silentRetry, transferID: "retry-silent", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "ordered-provider-silence", ordinal: silentRetry, transferID: "retry-silent",
      completion: providerCompletion(200, "{\"text\":\"\"}"))
    let heldSilence = try relaunched.recordVerdict(takeID: "ordered-provider-silence", ordinal: silentRetry, verdict: .silence)
    precondition(heldSilence == nil, "Provider silence overtook a pending original")
    let heldSuccess = try relaunched.recordVerdict(takeID: "ordered-provider-silence", ordinal: laterRetry,
      verdict: .success(Data("{\"text\":\"Later answer\"}".utf8)))
    precondition(heldSuccess == nil, "A later answer overtook a pending original")
    let orderedWinner = try relaunched.recordVerdict(takeID: "ordered-provider-silence", ordinal: 0, verdict: .failure)
    precondition(orderedWinner == silentRetry, "An earlier provider silence lost to a later success")

    _ = try relaunched.createTake(id: "provider-chunks")
    try relaunched.bindAttemptProvider(takeID: "provider-chunks", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "provider-chunks", ordinal: 0, units: ["chunk-0", "chunk-1"])
    for unit in ["chunk-0", "chunk-1"] {
      try relaunched.admit(takeID: "provider-chunks", ordinal: 0, transferID: unit, unit: unit) {}
      try relaunched.retainCompletion(takeID: "provider-chunks", ordinal: 0, transferID: unit,
        completion: providerCompletion(200, "{\"text\":\"\"}"))
    }
    let providerChunks = try relaunched.classifyProvider(takeID: "provider-chunks", ordinal: 0)
    precondition(providerChunks == .unclassified, "A provider chunk manifest was treated as a whole upload")
    do {
      _ = try relaunched.recordVerdict(takeID: "provider-chunks", ordinal: 0, verdict: .silence)
      preconditionFailure("Provider chunks settled as whole-file silence")
    } catch TakeAuthority.AuthorityError.blocked {}
    try relaunched.cancel(takeID: "provider-chunks")
    do {
      _ = try relaunched.classifyProvider(takeID: "provider-chunks", ordinal: 0)
      preconditionFailure("A cancelled provider take remained classifiable")
    } catch TakeAuthority.AuthorityError.blocked {}
    // A recording removed from History is cancelled before its row goes (OPEN-72): after a relaunch
    // the native authority admits no transfer for it, so no request can start from its audio.
    _ = try relaunched.createTake(id: "removed-before-send")
    try relaunched.bindAttemptProvider(takeID: "removed-before-send", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "removed-before-send", ordinal: 0, units: ["whole"])
    try relaunched.cancel(takeID: "removed-before-send")
    let afterRemoval = TakeAuthority(journal: TakeJournal(directory: directory))
    var removedSends = 0
    do {
      try afterRemoval.admit(takeID: "removed-before-send", ordinal: 0, transferID: "after-removal", unit: "whole") { removedSends += 1 }
      preconditionFailure("A removed recording admitted a transfer after relaunch")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterRemoval.declareUnits(takeID: "removed-before-send", ordinal: 0, units: ["whole", "more"])
      preconditionFailure("A removed recording declared new transfer units")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(removedSends == 0, "A removed recording started a send")
    // A legacy History row has no take of its own: removing it drops its ids at the owner, and
    // after a relaunch neither its legacy Retry upload nor its recovery write is admitted, while an
    // unrelated legacy job still is.
    try relaunched.dropLegacy(takeIDs: ["legacy-removed", "legacy-removed-job"])
    let afterLegacyRemoval = TakeAuthority(journal: TakeJournal(directory: directory))
    var legacySends = 0
    for job in ["legacy-removed-retry-1700000000000", "legacy-removed-job-retry-1700000000001", "legacy-removed"] {
      do {
        try afterLegacyRemoval.admitLegacyUpload(takeID: job) { legacySends += 1 }
        preconditionFailure("A removed legacy recording admitted an upload: \(job)")
      } catch TakeAuthority.AuthorityError.blocked {}
      do {
        try afterLegacyRemoval.writeLegacyRecovery(takeID: job) { legacySends += 1 }
        preconditionFailure("A removed legacy recording admitted a recovery write: \(job)")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    precondition(legacySends == 0, "A removed legacy recording started work")
    let legacyBlocked = try afterLegacyRemoval.blockedTakeIDs()
    precondition(legacyBlocked.contains("legacy-removed"), "A removed legacy row is not reported blocked")
    var keptLegacySends = 0
    try afterLegacyRemoval.admitLegacyUpload(takeID: "legacy-kept-retry-1700000000002") { keptLegacySends += 1 }
    precondition(keptLegacySends == 1, "An unrelated legacy upload was refused")
    let clearedDirectory = directory.appendingPathComponent("provider-clear")
    try FileManager.default.createDirectory(at: clearedDirectory, withIntermediateDirectories: true)
    let clearedAuthority = TakeAuthority(journal: TakeJournal(directory: clearedDirectory))
    _ = try clearedAuthority.createTake(id: "cleared-provider")
    try clearedAuthority.bindAttemptProvider(takeID: "cleared-provider", ordinal: 0, provider: .byok)
    try clearedAuthority.declareUnits(takeID: "cleared-provider", ordinal: 0, units: ["whole"])
    try clearedAuthority.admit(takeID: "cleared-provider", ordinal: 0, transferID: "before-clear", unit: "whole") {}
    try clearedAuthority.retainCompletion(takeID: "cleared-provider", ordinal: 0, transferID: "before-clear",
      completion: providerCompletion(200, "{\"text\":\"\"}"))
    try clearedAuthority.clear(verifiedActiveTakeID: nil)
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: clearedDirectory)).classifyProvider(takeID: "cleared-provider", ordinal: 0)
      preconditionFailure("A cleared provider take remained classifiable after reopen")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try relaunched.createTake(id: "local-upload-refusal")
    try relaunched.bindAttemptProvider(takeID: "local-upload-refusal", ordinal: 0, provider: .local)
    do {
      try relaunched.declareUnits(takeID: "local-upload-refusal", ordinal: 0, units: ["whole"])
      preconditionFailure("A Local attempt accepted an upload manifest")
    } catch TakeAuthority.AuthorityError.invalidState {}
    _ = try relaunched.createTake(id: "provider-upload")
    try relaunched.bindAttemptProvider(takeID: "provider-upload", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "provider-upload", ordinal: 0, units: ["whole"])
    try relaunched.bindAttemptProvider(takeID: "provider-upload", ordinal: 0, provider: .byok)
    try relaunched.admit(takeID: "provider-upload", ordinal: 0, transferID: "provider-whole", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "provider-upload", ordinal: 0, transferID: "provider-whole", completion: cloudCompletion(200, "{\"text\":\"Hello.\"}"))
    do {
      _ = try relaunched.recordVerdict(takeID: "provider-upload", ordinal: 0, verdict: .silence)
      preconditionFailure("An unclassified provider upload settled as silence")
    } catch TakeAuthority.AuthorityError.blocked {}

    for (id, provider, completion) in [
      ("cloud-unknown-transfer", TakeAuthority.AttemptProvider.cloud,
       try JSONSerialization.data(withJSONObject: ["status": 0, "body": "", "errorDomain": "NSURLErrorDomain", "errorCode": -1001])),
      ("provider-unknown-transfer", TakeAuthority.AttemptProvider.byok,
       try JSONSerialization.data(withJSONObject: ["version": 1, "errorCode": "PROVIDER_TIMED_OUT"]))
    ] {
      _ = try relaunched.createTake(id: id)
      try relaunched.bindAttemptProvider(takeID: id, ordinal: 0, provider: provider)
      try relaunched.declareUnits(takeID: id, ordinal: 0, units: ["whole"])
      try relaunched.admit(takeID: id, ordinal: 0, transferID: id + "-first", unit: "whole") {}
      try relaunched.retainCompletion(takeID: id, ordinal: 0, transferID: id + "-first", completion: completion)
      let reopened = TakeAuthority(journal: TakeJournal(directory: directory))
      var sent = false
      do {
        try reopened.admit(takeID: id, ordinal: 0, transferID: id + "-second", unit: "whole") { sent = true }
        preconditionFailure("An unknown transfer was automatically resent")
      } catch TakeAuthority.AuthorityError.duplicateTransfer {}
      precondition(!sent, "An unknown transfer reached the network again")
    }

    // An upload that never left the device (airplane mode) is a failure Automatic can answer;
    // a lost connection or timeout may have reached the server, so it stays unclassified above.
    for (id, provider, completion, classify) in [
      ("cloud-offline", TakeAuthority.AttemptProvider.cloud,
       try JSONSerialization.data(withJSONObject: ["status": 0, "body": "", "errorDomain": "NSURLErrorDomain", "errorCode": -1009]),
       { try relaunched.classifyCloud(takeID: "cloud-offline", ordinal: 0) }),
      ("provider-offline", TakeAuthority.AttemptProvider.byok,
       try JSONSerialization.data(withJSONObject: ["version": 1, "errorCode": "PROVIDER_UNDELIVERED"]),
       { try relaunched.classifyProvider(takeID: "provider-offline", ordinal: 0) })
    ] {
      _ = try relaunched.createTake(id: id)
      try relaunched.bindAttemptProvider(takeID: id, ordinal: 0, provider: provider)
      try relaunched.declareUnits(takeID: id, ordinal: 0, units: ["whole"])
      try relaunched.admit(takeID: id, ordinal: 0, transferID: id + "-first", unit: "whole") {}
      try relaunched.retainCompletion(takeID: id, ordinal: 0, transferID: id + "-first", completion: completion)
      let disposition = try classify()
      precondition(disposition == .failure, "\(id) was not classified as a failure")
      _ = try relaunched.recordVerdict(takeID: id, ordinal: 0, verdict: .failure)
      let fallback = try relaunched.registerRetry(takeID: id)
      precondition(fallback == 1, "\(id) did not open a fallback attempt")
    }

    // A request the provider transport lost mid-flight may have reached the server: it stays unclassified.
    _ = try relaunched.createTake(id: "provider-ambiguous")
    try relaunched.bindAttemptProvider(takeID: "provider-ambiguous", ordinal: 0, provider: .byok)
    try relaunched.declareUnits(takeID: "provider-ambiguous", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "provider-ambiguous", ordinal: 0, transferID: "provider-ambiguous-first", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "provider-ambiguous", ordinal: 0, transferID: "provider-ambiguous-first",
                                    completion: JSONSerialization.data(withJSONObject: ["version": 1, "errorCode": "PROVIDER_NETWORK_ERROR"]))
    let ambiguous = try relaunched.classifyProvider(takeID: "provider-ambiguous", ordinal: 0)
    precondition(ambiguous == .unclassified,
                 "An ambiguous provider network error was counted as undelivered")
    do {
      _ = try relaunched.recordVerdict(takeID: "provider-ambiguous", ordinal: 0, verdict: .failure)
      preconditionFailure("An ambiguous provider failure was recorded as a failure")
    } catch TakeAuthority.AuthorityError.blocked {}

    // Before admission nothing was sent, so the attempt may fail and open a fallback; once a transfer is admitted it may not.
    for provider in [TakeAuthority.AttemptProvider.cloud, .byok] {
      let id = "pre-admission-\(provider)"
      _ = try relaunched.createTake(id: id)
      try relaunched.bindAttemptProvider(takeID: id, ordinal: 0, provider: provider)
      _ = try relaunched.recordVerdict(takeID: id, ordinal: 0, verdict: .failure)
      let opened = try relaunched.registerRetry(takeID: id)
      precondition(opened == 1, "\(id) did not open a fallback attempt")
      let started = id + "-started"
      _ = try relaunched.createTake(id: started)
      try relaunched.bindAttemptProvider(takeID: started, ordinal: 0, provider: provider)
      try relaunched.declareUnits(takeID: started, ordinal: 0, units: ["whole"])
      try relaunched.admit(takeID: started, ordinal: 0, transferID: started + "-first", unit: "whole") {}
      do {
        _ = try relaunched.recordVerdict(takeID: started, ordinal: 0, verdict: .failure)
        preconditionFailure("A started transfer without a response was recorded as a failure")
      } catch TakeAuthority.AuthorityError.blocked {}
    }

    _ = try relaunched.createTake(id: "temporary-cloud-error")
    try relaunched.declareUnits(takeID: "temporary-cloud-error", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "temporary-cloud-error", ordinal: 0, transferID: "upload-first", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "temporary-cloud-error", ordinal: 0, transferID: "upload-first",
      completion: cloudCompletion(503, "{\"error\":\"Service unavailable\"}"))
    do {
      try relaunched.replaceManifestAfterFallback(takeID: "temporary-cloud-error", ordinal: 0, sourceTransferID: "upload-first", units: ["whole"])
      preconditionFailure("A transient server failure was treated as an approved fallback")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try relaunched.declareUnits(takeID: "temporary-cloud-error", ordinal: 0, units: ["whole"])
    } catch {
      preconditionFailure("An identical manifest could not be declared after a transient failure")
    }
    do {
      try relaunched.declareUnits(takeID: "temporary-cloud-error", ordinal: 0, units: ["other"])
      preconditionFailure("A retry replaced its existing manifest")
    } catch TakeAuthority.AuthorityError.invalidState {}
    do {
      try relaunched.admit(takeID: "temporary-cloud-error", ordinal: 0, transferID: "upload-second", unit: "whole") {}
    } catch {
      preconditionFailure("A confirmed transient failure could not retry its upload")
    }
    let retryPending = try relaunched.classifyCloud(takeID: "temporary-cloud-error", ordinal: 0)
    precondition(retryPending == .pending, "A replacement upload still in flight holds classification")
    try relaunched.retainCompletion(takeID: "temporary-cloud-error", ordinal: 0, transferID: "upload-second",
      completion: cloudCompletion(422, "{\"code\":\"NO_SPEECH_DETECTED\"}"))
    let retrySilent = try TakeAuthority(journal: TakeJournal(directory: directory))
      .classifyCloud(takeID: "temporary-cloud-error", ordinal: 0)
    precondition(retrySilent == .silence, "The latest confirmed upload determines its unit after restart")
    do {
      try relaunched.admit(takeID: "temporary-cloud-error", ordinal: 0, transferID: "upload-third", unit: "whole") {}
      preconditionFailure("A settled silent upload was sent again")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try relaunched.createTake(id: "unsupported-cloud-endpoint")
    try relaunched.declareUnits(takeID: "unsupported-cloud-endpoint", ordinal: 0, units: ["whole"])
    try relaunched.admit(takeID: "unsupported-cloud-endpoint", ordinal: 0, transferID: "endpoint-first", unit: "whole") {}
    try relaunched.retainCompletion(takeID: "unsupported-cloud-endpoint", ordinal: 0, transferID: "endpoint-first",
      completion: cloudCompletion(501, "{\"error\":\"Not implemented\"}"))
    do {
      try relaunched.admit(takeID: "unsupported-cloud-endpoint", ordinal: 0, transferID: "endpoint-second", unit: "whole") {}
      preconditionFailure("A deterministic 501 response was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try relaunched.createTake(id: "cancelled-dictation")
    try relaunched.declareUnits(takeID: "cancelled-dictation", ordinal: 0, units: ["whole"])
    try relaunched.cancel(takeID: "cancelled-dictation")
    let afterCancel = TakeAuthority(journal: TakeJournal(directory: directory))
    do {
      try afterCancel.admit(takeID: "cancelled-dictation", ordinal: 0, transferID: "cancelled-upload", unit: "whole") {}
      preconditionFailure("A cancelled take admitted an upload after restart")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try afterCancel.recordVerdict(takeID: "cancelled-dictation", ordinal: 0, verdict: .success(corrected))
      preconditionFailure("A cancelled take accepted a verdict after restart")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try afterCancel.registerRetry(takeID: "cancelled-dictation")
      preconditionFailure("A cancelled take accepted Retry after restart")
    } catch TakeAuthority.AuthorityError.blocked {}
    try afterCancel.cancel(takeID: "cancelled-dictation")
    _ = try afterCancel.createTake(id: "cancelled-copy")
    _ = try afterCancel.recordVerdict(takeID: "cancelled-copy", ordinal: 0, verdict: .success(corrected))
    guard let copyWinner = try afterCancel.winner(takeID: "cancelled-copy") else { preconditionFailure() }
    try afterCancel.prepareDeferredCopy(takeID: "cancelled-copy", version: copyWinner.version, baseline: baseline)
    try afterCancel.cancel(takeID: "cancelled-copy")
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).claimDeferredCopy(
        takeID: "cancelled-copy", version: copyWinner.version, readBaseline: { baseline },
        write: { preconditionFailure("A cancelled copy was written") })
      preconditionFailure("A cancelled copy was claimed after restart")
    } catch TakeAuthority.AuthorityError.blocked {}
    let capturedContext = Data("{\"provider\":\"cloud\",\"language\":\"en\",\"clientTranscriptionId\":\"recording-42\",\"audioUri\":\"file:///recordings/42.m4a\"}".utf8)
    _ = try afterCancel.createTake(id: "captured-settings", context: capturedContext)
    let restoredContext = try TakeAuthority(journal: TakeJournal(directory: directory)).context(takeID: "captured-settings")
    precondition(restoredContext == capturedContext, "A relaunched take lost its captured context")
    _ = try afterCancel.createTake(id: "native-capture-context")
    do {
      try afterCancel.bindContext(takeID: "native-capture-context", context: Data())
      preconditionFailure("An empty capture context was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    try afterCancel.bindContext(takeID: "native-capture-context", context: capturedContext)
    do {
      try TakeAuthority(journal: TakeJournal(directory: directory)).bindContext(takeID: "native-capture-context", context: capturedContext)
    } catch {
      preconditionFailure("The same capture settings could not be rebound after reopen")
    }
    let lateContext = try afterCancel.context(takeID: "native-capture-context")
    precondition(lateContext == capturedContext, "A native capture lost its bound settings on reopen")
    do {
      try afterCancel.bindContext(takeID: "native-capture-context", context: Data("{\"provider\":\"local\"}".utf8))
      preconditionFailure("A later route replaced the native capture's settings")
    } catch TakeAuthority.AuthorityError.invalidState {}
    _ = try afterCancel.createTake(id: "already-uploading-context")
    try afterCancel.declareUnits(takeID: "already-uploading-context", ordinal: 0, units: ["whole"])
    try afterCancel.admit(takeID: "already-uploading-context", ordinal: 0, transferID: "already-uploading-transfer", unit: "whole") {}
    do {
      try afterCancel.bindContext(takeID: "already-uploading-context", context: capturedContext)
      preconditionFailure("Settings were bound after the first upload")
    } catch TakeAuthority.AuthorityError.blocked {}
    try afterCancel.clear(verifiedActiveTakeID: nil)
    do {
      try afterCancel.bindContext(takeID: "native-capture-context", context: capturedContext)
      preconditionFailure("A Clear-covered capture accepted its settings")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try afterCancel.context(takeID: "captured-settings")
      preconditionFailure("A Clear-covered take exposed its captured context")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "active-recovery-capture")
    _ = try afterCancel.createTake(id: "old-finished-take")
    try afterCancel.clear(verifiedActiveTakeID: "active-recovery-capture")
    _ = try afterCancel.createTake(id: "new-take")
    _ = try afterCancel.createTake(id: "cancelled-later-take")
    try afterCancel.cancel(takeID: "cancelled-later-take")
    let liveIDs = try TakeAuthority(journal: TakeJournal(directory: directory)).liveTakeIDs()
    precondition(liveIDs == ["active-recovery-capture", "new-take"],
                 "Recovery must list the exempt active capture and new take, but not cleared or cancelled takes")
    let blockedIDs = Set(try TakeAuthority(journal: TakeJournal(directory: directory)).blockedTakeIDs())
    precondition(blockedIDs.contains("old-finished-take"), "Recovery omitted a cleared take without a History row")
    precondition(blockedIDs.contains("cancelled-later-take"), "Recovery omitted a cancelled take without a History row")
    precondition(!blockedIDs.contains("active-recovery-capture"), "Recovery blocked the verified active capture")
    precondition(!blockedIDs.contains("new-take"), "Recovery blocked a take born after Clear")

    var publishedStarts = 0
    _ = try afterCancel.createTake(id: "keyboard-request", afterCreate: { publishedStarts += 1 })
    do {
      _ = try afterCancel.createTake(id: "keyboard-request", afterCreate: { publishedStarts += 1 })
      preconditionFailure("A duplicate take published another start request")
    } catch TakeAuthority.AuthorityError.invalidState {}
    precondition(publishedStarts == 1, "A duplicate start request was published")
    do {
      _ = try afterCancel.createTake(id: "uncertain-keyboard-request", afterCreate: {
        publishedStarts += 1
        throw NSError(domain: "start-request", code: 1)
      })
      preconditionFailure("A failed start-request publication did not propagate")
    } catch let error as NSError where error.domain == "start-request" {}
    do {
      _ = try TakeAuthority(journal: TakeJournal(directory: directory)).createTake(id: "uncertain-keyboard-request", afterCreate: { publishedStarts += 1 })
      preconditionFailure("An uncertain start request was published again")
    } catch TakeAuthority.AuthorityError.invalidState {}
    precondition(publishedStarts == 2, "An uncertain start request was replayed")
    var starts = 0
    do {
      try afterCancel.admitCapture(takeID: "uncertain-keyboard-request", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A capture whose owner publication failed was admitted")
    } catch TakeAuthority.AuthorityError.blocked {}

    _ = try afterCancel.createTake(id: "capture-owned")
    var owner = "newer-take"
    do {
      try afterCancel.markCapturePublished(takeID: "capture-owned", ownerIsCurrent: { owner == "capture-owned" })
      preconditionFailure("A stale capture owner was marked published")
    } catch TakeAuthority.AuthorityError.blocked {}
    owner = "capture-owned"
    try afterCancel.markCapturePublished(takeID: "capture-owned", ownerIsCurrent: { owner == "capture-owned" })
    owner = "newer-take"
    do {
      try afterCancel.admitCapture(takeID: "capture-owned", ownerIsCurrent: { owner == "capture-owned" }, start: { starts += 1 })
      preconditionFailure("A stale capture owner was admitted")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(starts == 0, "A stale capture started recording")
    owner = "capture-owned"
    try afterCancel.admitCapture(takeID: "capture-owned", ownerIsCurrent: { owner == "capture-owned" }, start: { starts += 1 })
    precondition(starts == 1, "The current capture did not start")
    do {
      try TakeAuthority(journal: TakeJournal(directory: directory)).admitCapture(takeID: "capture-owned", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("An admitted capture started again after reopen")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(starts == 1, "A capture started more than once")
    do {
      try afterCancel.markCapturePublished(takeID: "capture-owned", ownerIsCurrent: { true })
      preconditionFailure("An admitted capture was published again")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "capture-cleared")
    try afterCancel.markCapturePublished(takeID: "capture-cleared", ownerIsCurrent: { true })
    try afterCancel.clear(verifiedActiveTakeID: "active-recovery-capture")
    do {
      try afterCancel.markCapturePublished(takeID: "capture-cleared", ownerIsCurrent: { true })
      preconditionFailure("A Clear-covered capture was published")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-cleared", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A Clear-covered capture started")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "capture-cancelled")
    try afterCancel.markCapturePublished(takeID: "capture-cancelled", ownerIsCurrent: { true })
    try afterCancel.cancel(takeID: "capture-cancelled")
    do {
      try afterCancel.markCapturePublished(takeID: "capture-cancelled", ownerIsCurrent: { true })
      preconditionFailure("A cancelled capture was published")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-cancelled", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A cancelled capture started")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(starts == 1, "A covered capture started recording")
    _ = try afterCancel.createTake(id: "capture-after-retry")
    try afterCancel.markCapturePublished(takeID: "capture-after-retry", ownerIsCurrent: { true })
    _ = try afterCancel.registerRetry(takeID: "capture-after-retry")
    do {
      try afterCancel.markCapturePublished(takeID: "capture-after-retry", ownerIsCurrent: { true })
      preconditionFailure("A capture was published after a Retry")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-after-retry", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A capture started after a Retry was registered")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "capture-after-upload")
    try afterCancel.markCapturePublished(takeID: "capture-after-upload", ownerIsCurrent: { true })
    try afterCancel.declareUnits(takeID: "capture-after-upload", ordinal: 0, units: ["whole"])
    try afterCancel.admit(takeID: "capture-after-upload", ordinal: 0, transferID: "already-sent", unit: "whole") {}
    do {
      try afterCancel.markCapturePublished(takeID: "capture-after-upload", ownerIsCurrent: { true })
      preconditionFailure("A capture was published after an upload")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-after-upload", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A capture started after an upload was admitted")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(starts == 1, "A capture started after processing began")
    _ = try afterCancel.createTake(id: "capture-failed")
    try afterCancel.markCapturePublished(takeID: "capture-failed", ownerIsCurrent: { true })
    _ = try afterCancel.recordVerdict(takeID: "capture-failed", ordinal: 0, verdict: .failure)
    do {
      try afterCancel.markCapturePublished(takeID: "capture-failed", ownerIsCurrent: { true })
      preconditionFailure("A failed capture was published")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-failed", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A failed original capture started")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "capture-settled")
    try afterCancel.markCapturePublished(takeID: "capture-settled", ownerIsCurrent: { true })
    _ = try afterCancel.recordVerdict(takeID: "capture-settled", ordinal: 0, verdict: .success(Data("Done".utf8)))
    do {
      try afterCancel.markCapturePublished(takeID: "capture-settled", ownerIsCurrent: { true })
      preconditionFailure("A settled capture was published")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try afterCancel.admitCapture(takeID: "capture-settled", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A settled take started capturing")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try afterCancel.createTake(id: "capture-uncertain-start")
    try afterCancel.markCapturePublished(takeID: "capture-uncertain-start", ownerIsCurrent: { true })
    do {
      try afterCancel.admitCapture(takeID: "capture-uncertain-start", ownerIsCurrent: { true }, start: {
        starts += 1
        throw NSError(domain: "capture", code: 1)
      })
      preconditionFailure("A failed capture start did not propagate")
    } catch let error as NSError where error.domain == "capture" {}
    do {
      try TakeAuthority(journal: TakeJournal(directory: directory)).admitCapture(takeID: "capture-uncertain-start", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("An uncertain capture start was replayed")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(starts == 2, "An uncertain capture started twice")

    let publicationDirectory = directory.appendingPathComponent("publication")
    try FileManager.default.createDirectory(at: publicationDirectory, withIntermediateDirectories: true)
    let publication = TakeAuthority(journal: TakeJournal(directory: publicationDirectory))
    let ownerFile = publicationDirectory.appendingPathComponent("owner")
    var publishedCaptureStarts = 0
    do {
      _ = try publication.createPublishedCapture(takeID: "published-capture", publish: {
        try Data("published-capture".utf8).write(to: ownerFile)
      }, ownerIsCurrent: {
        try String(contentsOf: ownerFile, encoding: .utf8) == "published-capture"
      })
      try TakeAuthority(journal: TakeJournal(directory: publicationDirectory)).admitCapture(takeID: "published-capture", ownerIsCurrent: {
        try String(contentsOf: ownerFile, encoding: .utf8) == "published-capture"
      }, start: { publishedCaptureStarts += 1 })
    } catch {
      preconditionFailure("A successfully published capture did not start")
    }
    precondition(publishedCaptureStarts == 1, "A successfully published capture did not start")
    do {
      _ = try publication.createPublishedCapture(takeID: "failed-publication", publish: {
        try Data("failed-publication".utf8).write(to: ownerFile)
        throw NSError(domain: "publication", code: 1)
      }, ownerIsCurrent: { true })
      preconditionFailure("A failed capture publication was confirmed")
    } catch let error as NSError where error.domain == "publication" {}
    do {
      try publication.admitCapture(takeID: "failed-publication", ownerIsCurrent: { true }, start: { publishedCaptureStarts += 1 })
      preconditionFailure("A failed capture publication permitted recording")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try publication.createPublishedCapture(takeID: "replaced-publication", publish: {
        try Data("newer-owner".utf8).write(to: ownerFile)
      }, ownerIsCurrent: {
        try String(contentsOf: ownerFile, encoding: .utf8) == "replaced-publication"
      })
      preconditionFailure("A replaced capture owner was confirmed")
    } catch TakeAuthority.AuthorityError.blocked {}
    try Data("replaced-publication".utf8).write(to: ownerFile)
    do {
      try publication.admitCapture(takeID: "replaced-publication", ownerIsCurrent: { true }, start: { publishedCaptureStarts += 1 })
      preconditionFailure("An unconfirmed replaced owner permitted recording")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(publishedCaptureStarts == 1, "A failed or replaced publication started recording")

    let suite = ProcessInfo.processInfo.environment["TAKE_AUTHORITY_TEST_SUITE"]!
    let realDefaults = UserDefaults(suiteName: "\(suite).real")!
    let keyboardDirectory = directory.appendingPathComponent("keyboard-publication")
    try FileManager.default.createDirectory(at: keyboardDirectory, withIntermediateDirectories: true)
    let keyboardAuthority = TakeAuthority(journal: TakeJournal(directory: keyboardDirectory))
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-capture-42", defaults: realDefaults) {
        realDefaults.set("recording", forKey: "keyboard_transcription_status")
      }
    } catch {
      preconditionFailure("Keyboard capture owner was not published")
    }
    precondition(realDefaults.string(forKey: "keyboard_recording_job_id") == "keyboard-capture-42" &&
                 realDefaults.string(forKey: "keyboard_transcription_status") == "recording", "Keyboard capture owner was not published")
    var keyboardStarts = 0
    try keyboardAuthority.admitCapture(takeID: "keyboard-capture-42", ownerIsCurrent: {
      realDefaults.synchronize() && realDefaults.string(forKey: "keyboard_recording_job_id") == "keyboard-capture-42"
    }, start: { keyboardStarts += 1 })
    precondition(keyboardStarts == 1, "A published keyboard capture did not start")
    let refusedSync = RefusedCaptureSyncDefaults(suiteName: "\(suite).sync")!
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-sync-refused", defaults: refusedSync)
      preconditionFailure("Keyboard capture ignored a refused owner synchronization")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try keyboardAuthority.admitCapture(takeID: "keyboard-sync-refused", ownerIsCurrent: { true }, start: { keyboardStarts += 1 })
      preconditionFailure("A keyboard capture started after owner synchronization failed")
    } catch TakeAuthority.AuthorityError.blocked {}
    let refusedOwner = RefusedCaptureOwnerDefaults(suiteName: "\(suite).write")!
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-owner-refused", defaults: refusedOwner)
      preconditionFailure("Keyboard capture ignored a refused owner write")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try keyboardAuthority.admitCapture(takeID: "keyboard-owner-refused", ownerIsCurrent: { true }, start: { keyboardStarts += 1 })
      preconditionFailure("A keyboard capture started after its owner write failed")
    } catch TakeAuthority.AuthorityError.blocked {}
    let refusedConfirmation = ChangedCaptureDefaults(suiteName: "\(suite).second")!
    refusedConfirmation.refuseSecondSync = true
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-confirmation-refused", defaults: refusedConfirmation)
      preconditionFailure("Keyboard capture ignored a refused owner confirmation")
    } catch TakeAuthority.AuthorityError.blocked {}
    let movedOwner = ChangedCaptureDefaults(suiteName: "\(suite).moved")!
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-owner-moved", defaults: movedOwner)
      preconditionFailure("Keyboard capture confirmed an owner that moved")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      _ = try keyboardAuthority.createPublishedKeyboardCapture(takeID: "keyboard-preparation-failed", defaults: realDefaults) {
        throw NSError(domain: "preparation", code: 1)
      }
      preconditionFailure("Keyboard capture ignored a failed preparation")
    } catch let error as NSError where error.domain == "preparation" {}
    for takeID in ["keyboard-confirmation-refused", "keyboard-owner-moved", "keyboard-preparation-failed"] {
      do {
        try keyboardAuthority.admitCapture(takeID: takeID, ownerIsCurrent: { true }, start: { keyboardStarts += 1 })
        preconditionFailure("An unconfirmed keyboard capture started")
      } catch TakeAuthority.AuthorityError.blocked {}
    }
    precondition(keyboardStarts == 1, "A keyboard capture with an unconfirmed owner started")

    let inventoryDirectory = directory.appendingPathComponent("legacy-inventory")
    try FileManager.default.createDirectory(at: inventoryDirectory, withIntermediateDirectories: true)
    let inventory = TakeAuthority(journal: TakeJournal(directory: inventoryDirectory))
    let one = Data("first captured route".utf8), two = Data("second captured route".utf8)
    do {
      _ = try inventory.migrateLegacyInventory { [(id: "first", context: one), (id: "", context: two)] }
      preconditionFailure("An invalid legacy inventory was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    let afterInvalidInventory = try inventory.liveTakeIDs()
    precondition(afterInvalidInventory.isEmpty, "An invalid inventory was partially imported")
    do {
      _ = try inventory.migrateLegacyInventory { throw NSError(domain: "inventory-read", code: 1) }
      preconditionFailure("An unreadable inventory was treated as empty")
    } catch let error as NSError where error.domain == "inventory-read" {}
    do {
      _ = try inventory.migrateLegacyInventory { [(id: "first", context: one), (id: "first", context: two)] }
      preconditionFailure("A duplicate legacy identity was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    let importedInventory = try inventory.migrateLegacyInventory { [(id: "first", context: one), (id: "second", context: two)] }
    precondition(importedInventory["first"] == .imported && importedInventory["second"] == .imported,
                 "The complete legacy inventory was not imported")
    let reopenedInventory = TakeAuthority(journal: TakeJournal(directory: inventoryDirectory))
    let repeatedInventory = try reopenedInventory.migrateLegacyInventory { [(id: "first", context: one), (id: "second", context: two)] }
    precondition(repeatedInventory["first"] == .existing && repeatedInventory["second"] == .existing,
                 "A restarted inventory import was not idempotent")
    do {
      _ = try reopenedInventory.migrateLegacyInventory { [(id: "first", context: two), (id: "new", context: one)] }
      preconditionFailure("A changed legacy identity was accepted")
    } catch TakeAuthority.AuthorityError.invalidState {}
    let afterMismatch = try reopenedInventory.liveTakeIDs()
    precondition(!afterMismatch.contains("new"), "A conflicting inventory was partially imported")
    try reopenedInventory.clear(verifiedActiveTakeID: nil)
    let coveredInventory = try reopenedInventory.migrateLegacyInventory { [(id: "first", context: one), (id: "late", context: two)] }
    precondition(coveredInventory["first"] == .blocked && coveredInventory["late"] == .blocked,
                 "An inventory discovered after Clear escaped the fence")

    let markerInventoryDirectory = directory.appendingPathComponent("marker-inventory")
    try FileManager.default.createDirectory(at: markerInventoryDirectory, withIntermediateDirectories: true)
    let markerInventory = TakeAuthority(journal: TakeJournal(directory: markerInventoryDirectory))
    let oldID = "1700000000000-old", laterID = "1700000002000-later"
    _ = try markerInventory.migrateLegacyInventory { [(id: oldID, context: one)] }
    let oldCutoff = markerInventoryDirectory.appendingPathComponent("group.example.keyboard_cleared_before")
    try "1700000001000,".write(to: oldCutoff, atomically: true, encoding: .utf8)
    let afterMarker = try markerInventory.migrateLegacyInventory {
      [(id: oldID, context: one), (id: "1700000000001-late", context: one), (id: laterID, context: two)]
    }
    precondition(afterMarker[oldID] == .blocked && afterMarker["1700000000001-late"] == .blocked && afterMarker[laterID] == .imported,
                 "Legacy migration did not honor the historical Clear for existing and newly discovered takes")
    try FileManager.default.removeItem(at: oldCutoff)
    let persistedMarker = try markerInventory.migrateLegacyInventory { [(id: "1700000000002-after", context: one)] }
    precondition(persistedMarker["1700000000002-after"] == .blocked, "A removed historical marker reopened legacy migration")

    do {
      let winnerDirectory = directory.appendingPathComponent("legacy-winner")
      try FileManager.default.createDirectory(at: winnerDirectory, withIntermediateDirectories: true)
      let winnerAuthority = TakeAuthority(journal: TakeJournal(directory: winnerDirectory))
      let legacyID = "1700000010000-report"
      let legacyContext = Data(#"{"version":1,"source":"keyboard","route":{"provider":"cloud"}}"#.utf8)
      let legacyPayload = Data(#"{"id":"1700000010000-report","text":"Send the report.","originalText":"send the report"}"#.utf8)
      let importedWinner = try winnerAuthority.migrateLegacyWinner(id: legacyID) { (context: legacyContext, payload: legacyPayload, audioURI: "file:///legacy/report.m4a") }
      precondition(importedWinner == .imported, "A proven completed legacy take was not imported")
      let legacyWinner = try winnerAuthority.winner(takeID: legacyID)!
      precondition(legacyWinner.payload == legacyPayload, "Legacy migration changed the completed text")
      let repeatedWinner = try winnerAuthority.migrateLegacyWinner(id: legacyID) { (context: legacyContext, payload: legacyPayload, audioURI: "file:///legacy/report.m4a") }
      let repeatedVersion = try winnerAuthority.winner(takeID: legacyID)?.version
      precondition(repeatedWinner == .existing && repeatedVersion == legacyWinner.version,
                   "Legacy migration did not retain its immutable winner")
      do {
        _ = try winnerAuthority.migrateLegacyWinner(id: legacyID) { (context: legacyContext, payload: Data("changed".utf8), audioURI: "file:///legacy/report.m4a") }
        preconditionFailure("A changed legacy source replaced the winner")
      } catch TakeAuthority.AuthorityError.invalidState {}
      do {
        try winnerAuthority.claimInitialDelivery(takeID: legacyID, version: legacyWinner.version, ownerIsCurrent: { true }) { _ in }
        preconditionFailure("A migrated result was replayed into a field")
      } catch TakeAuthority.AuthorityError.blocked {}
      let handoffID = "1700000010002-handoff"
      let handoffPayload = Data(#"{"id":"1700000010002-handoff","text":"Send the report.","originalText":"send the report"}"#.utf8)
      let importedHandoff = try winnerAuthority.migrateLegacyHandoffWinner(id: handoffID) { (context: legacyContext, payload: handoffPayload) }
      precondition(importedHandoff == .imported, "A completed legacy handoff without audio was not imported")
      let handoffWinner = try winnerAuthority.winner(takeID: handoffID)!
      let handoffUnattributed = try winnerAuthority.isLegacyUnattributed(takeID: handoffID)
      let directUnattributed = try winnerAuthority.isLegacyUnattributed(takeID: legacyID)
      precondition(handoffUnattributed && !directUnattributed, "The source's unrecorded account provenance was lost")
      let repeatedHandoff = try winnerAuthority.migrateLegacyHandoffWinner(id: handoffID) { (context: legacyContext, payload: handoffPayload) }
      let repeatedHandoffVersion = try winnerAuthority.winner(takeID: handoffID)?.version
      precondition(repeatedHandoff == .existing && repeatedHandoffVersion == handoffWinner.version,
                   "A repeated handoff import changed its immutable winner")
      do {
        _ = try winnerAuthority.migrateLegacyHandoffWinner(id: handoffID) { (context: legacyContext, payload: Data("changed".utf8)) }
        preconditionFailure("A changed handoff source replaced the winner")
      } catch TakeAuthority.AuthorityError.invalidState {}
      do {
        try winnerAuthority.claimInitialDelivery(takeID: handoffID, version: handoffWinner.version, ownerIsCurrent: { true }, deliver: { _ in })
        preconditionFailure("A migrated handoff was replayed into a field")
      } catch TakeAuthority.AuthorityError.blocked {}
      try winnerAuthority.clear(verifiedActiveTakeID: nil)
      let clearedHandoff = try winnerAuthority.migrateLegacyHandoffWinner(id: handoffID) { (context: legacyContext, payload: handoffPayload) }
      precondition(clearedHandoff == .blocked, "A cleared handoff winner returned")
      let lateHandoff = try winnerAuthority.migrateLegacyHandoffWinner(id: "1700000010003-late") { (context: legacyContext, payload: handoffPayload) }
      precondition(lateHandoff == .blocked, "A handoff discovered after Clear escaped its fence")
      let clearedWinner = try winnerAuthority.migrateLegacyWinner(id: legacyID) { (context: legacyContext, payload: legacyPayload, audioURI: "file:///legacy/report.m4a") }
      precondition(clearedWinner == .blocked, "A cleared imported legacy winner returned")
      let lateWinner = try winnerAuthority.migrateLegacyWinner(id: "1700000010001-late") { (context: legacyContext, payload: legacyPayload, audioURI: "file:///legacy/report.m4a") }
      precondition(lateWinner == .blocked, "A completed legacy take discovered after Clear escaped its fence")
    }

    let legacyDirectory = directory.appendingPathComponent("legacy")
    try FileManager.default.createDirectory(at: legacyDirectory, withIntermediateDirectories: true)
    let legacy = TakeAuthority(journal: TakeJournal(directory: legacyDirectory))
    let legacyContext = Data("{\"audio\":\"recording.m4a\",\"provider\":\"cloud\"}".utf8)
    let absent = try legacy.migrateLegacyTake(id: "legacy-take", readContext: { nil })
    let liveAfterAbsent = try legacy.liveTakeIDs()
    precondition(absent == .absent && liveAfterAbsent.isEmpty, "Absent legacy audio made a take")
    do {
      _ = try legacy.migrateLegacyTake(id: "unreadable-legacy", readContext: { throw NSError(domain: "legacy-read", code: 1) })
      preconditionFailure("An unreadable legacy source was treated as absent")
    } catch let error as NSError where error.domain == "legacy-read" {}
    let liveAfterReadFailure = try legacy.liveTakeIDs()
    precondition(liveAfterReadFailure.isEmpty, "A failed legacy read made a take")
    let imported = try legacy.migrateLegacyTake(id: "legacy-take", readContext: { legacyContext })
    precondition(imported == .imported, "A provable legacy take was not imported")
    let reopenedLegacy = TakeAuthority(journal: TakeJournal(directory: legacyDirectory))
    let restoredLegacyContext = try reopenedLegacy.context(takeID: "legacy-take")
    precondition(restoredLegacyContext == legacyContext, "Legacy context was not retained")
    let existing = try reopenedLegacy.migrateLegacyTake(id: "legacy-take", readContext: { legacyContext })
    precondition(existing == .existing, "Legacy migration was not durable and idempotent")
    do {
      _ = try reopenedLegacy.migrateLegacyTake(id: "legacy-take", readContext: { Data("another recording".utf8) })
      preconditionFailure("A different legacy take replaced a known identity")
    } catch TakeAuthority.AuthorityError.invalidState {}
    do {
      try reopenedLegacy.markCapturePublished(takeID: "legacy-take", ownerIsCurrent: { true })
      preconditionFailure("A migrated capture was published")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try reopenedLegacy.admitCapture(takeID: "legacy-take", ownerIsCurrent: { true }, start: { starts += 1 })
      preconditionFailure("A migrated recording started capturing again")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try reopenedLegacy.recordVerdict(takeID: "legacy-take", ordinal: 0, verdict: .success(Data("Recovered text".utf8)))
    let legacyWinner = try reopenedLegacy.winner(takeID: "legacy-take")!
    do {
      try reopenedLegacy.prepareDeferredCopy(takeID: "legacy-take", version: legacyWinner.version,
                                             baseline: .init(changeCount: 3, continuity: "old-pasteboard"))
      preconditionFailure("A migrated legacy take prepared a deferred copy")
    } catch TakeAuthority.AuthorityError.blocked {}
    try reopenedLegacy.clear(verifiedActiveTakeID: nil)
    let blockedExisting = try reopenedLegacy.migrateLegacyTake(id: "legacy-take", readContext: { legacyContext })
    let blockedNew = try reopenedLegacy.migrateLegacyTake(id: "legacy-found-after-clear", readContext: { legacyContext })
    precondition(blockedExisting == .blocked && blockedNew == .blocked,
                 "Legacy recovery escaped the durable Clear fence")
    let legacyPendingErasure = try reopenedLegacy.pendingErasures()
    precondition(legacyPendingErasure == ["legacy-take", "legacy-found-after-clear"],
                 "Clear did not track legacy recoveries for erasure")
    _ = try reopenedLegacy.createTake(id: "new-after-legacy-clear")
    try reopenedLegacy.stageLegacyAudioErasure {
      [(id: "legacy-take", uri: "file:///cache/transcript-audio/legacy-take.m4a"),
       (id: "new-after-legacy-clear", uri: "file:///cache/transcript-audio/new.m4a")]
    }
    let migratedAfterClear = TakeAuthority(journal: TakeJournal(directory: legacyDirectory))
    let stagedLegacyAudio = try migratedAfterClear.erasureAudio(takeID: "legacy-take")
    precondition(stagedLegacyAudio == "file:///cache/transcript-audio/legacy-take.m4a", "A covered legacy recording was lost from the durable erasure queue")
    let newAudio = try migratedAfterClear.retainedAudio(takeID: "new-after-legacy-clear")
    precondition(newAudio == nil, "Legacy erasure covered a new take")
    do {
      try migratedAfterClear.stageLegacyAudioErasure { [(id: "legacy-take", uri: "file:///cache/transcript-audio/different.m4a")] }
      preconditionFailure("A conflicting legacy recording replaced the erasure obligation")
    } catch TakeAuthority.AuthorityError.invalidState {}
    let blockedLegacyIDs = try migratedAfterClear.blockedTakeIDs()
    precondition(blockedLegacyIDs.contains("legacy-found-after-clear"), "A blocked legacy identity was lost on reopen")
    do {
      _ = try migratedAfterClear.context(takeID: "legacy-found-after-clear")
      preconditionFailure("A blocked legacy recovery exposed its context")
    } catch TakeAuthority.AuthorityError.blocked {}
    let emptyClearDirectory = directory.appendingPathComponent("empty-clear")
    try FileManager.default.createDirectory(at: emptyClearDirectory, withIntermediateDirectories: true)
    let emptyClear = TakeAuthority(journal: TakeJournal(directory: emptyClearDirectory))
    try emptyClear.clear(verifiedActiveTakeID: nil)
    let blockedAfterEmptyClear = try emptyClear.migrateLegacyTake(id: "legacy-after-empty-clear", readContext: { legacyContext })
    precondition(blockedAfterEmptyClear == .blocked, "Clear of empty History did not fence later legacy discovery")

    let inventoryClearDirectory = directory.appendingPathComponent("inventory-clear")
    try FileManager.default.createDirectory(at: inventoryClearDirectory, withIntermediateDirectories: true)
    let inventoryClear = TakeAuthority(journal: TakeJournal(directory: inventoryClearDirectory))
    do {
      try inventoryClear.clear(verifiedActiveTake: { nil }, legacyIDs: { throw NSError(domain: "unreadable inventory", code: 1) })
      preconditionFailure("Clear accepted an unreadable legacy inventory")
    } catch let error as NSError { precondition(error.domain == "unreadable inventory") }
    try inventoryClear.clear(verifiedActiveTake: { nil }, legacyIDs: { ["legacy-cloud-take", "legacy-direct-take"] })
    let inventoryAfterRestart = TakeAuthority(journal: TakeJournal(directory: inventoryClearDirectory))
    let coveredLegacy = try inventoryAfterRestart.blockedTakeIDs()
    precondition(coveredLegacy.contains("legacy-cloud-take") && coveredLegacy.contains("legacy-direct-take"),
                 "Clear did not persist legacy inventory identities")
    _ = try inventoryAfterRestart.createTake(id: "new-capture-after-clear")
    try inventoryAfterRestart.coverDiscoveredLegacy(read: { ["legacy-discovered-after-clear", "new-capture-after-clear"] })
    let liveAfterLegacyClear = try inventoryAfterRestart.liveTakeIDs()
    precondition(liveAfterLegacyClear.contains("new-capture-after-clear"), "A new capture was covered by legacy Clear")
    let blockedAfterDiscovery = try inventoryAfterRestart.blockedTakeIDs()
    precondition(blockedAfterDiscovery.contains("legacy-discovered-after-clear"), "A late legacy identity survived Clear")
    let afterSecondRestart = TakeAuthority(journal: TakeJournal(directory: inventoryClearDirectory))
    let blockedAfterSecondRestart = try afterSecondRestart.blockedTakeIDs()
    precondition(blockedAfterSecondRestart.contains("legacy-discovered-after-clear"))

    var legacyWrites = 0
    do {
      try inventoryAfterRestart.writeLegacyRecovery(takeID: "legacy-discovered-after-clear") { legacyWrites += 1 }
      preconditionFailure("A covered legacy result was written")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try inventoryAfterRestart.writeLegacyRecovery(takeID: nil) { legacyWrites += 1 }
      preconditionFailure("An unidentified legacy result was written after Clear")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(legacyWrites == 0)

    let copyOrderDirectory = directory.appendingPathComponent("legacy-copy-order")
    try FileManager.default.createDirectory(at: copyOrderDirectory, withIntermediateDirectories: true)
    let copyOrder = TakeAuthority(journal: TakeJournal(directory: copyOrderDirectory))
    let orderBaseline = TakeAuthority.PasteboardBaseline(changeCount: 7, continuity: "continuous-pasteboard")
    _ = try copyOrder.createTake(id: "new-take-before-import")
    _ = try copyOrder.recordVerdict(takeID: "new-take-before-import", ordinal: 0, verdict: .success(Data("New text".utf8)))
    let firstVersion = try copyOrder.winner(takeID: "new-take-before-import")!.version
    try copyOrder.prepareDeferredCopy(takeID: "new-take-before-import", version: firstVersion, baseline: orderBaseline)
    _ = try copyOrder.migrateLegacyTake(id: "old-take-after-preparation", readContext: { legacyContext })
    var copies = 0
    let claimedAfterImport: Bool
    do {
      claimedAfterImport = try copyOrder.claimDeferredCopy(takeID: "new-take-before-import", version: firstVersion,
                                                           readBaseline: { orderBaseline }, write: { copies += 1 })
    } catch {
      preconditionFailure("Legacy import displaced a prepared copy owner")
    }
    precondition(claimedAfterImport && copies == 1, "Legacy import prevented the newer prepared copy")
    _ = try copyOrder.createTake(id: "new-take-before-preparation")
    _ = try copyOrder.recordVerdict(takeID: "new-take-before-preparation", ordinal: 0, verdict: .success(Data("Next text".utf8)))
    let secondVersion = try copyOrder.winner(takeID: "new-take-before-preparation")!.version
    _ = try copyOrder.migrateLegacyTake(id: "old-take-before-preparation", readContext: { legacyContext })
    do {
      try copyOrder.prepareDeferredCopy(takeID: "new-take-before-preparation", version: secondVersion, baseline: orderBaseline)
    } catch {
      preconditionFailure("Legacy import displaced the newer copy owner before preparation")
    }

    let eraseDirectory = directory.appendingPathComponent("erase")
    try FileManager.default.createDirectory(at: eraseDirectory, withIntermediateDirectories: true)
    let eraseAuthority = TakeAuthority(journal: TakeJournal(directory: eraseDirectory))
    _ = try eraseAuthority.createTake(id: "old-take-for-erasure")
    _ = try eraseAuthority.createTake(id: "active-for-erasure")
    let audioFile = eraseDirectory.appendingPathComponent("old-audio.m4a")
    let resultFile = eraseDirectory.appendingPathComponent("old-result.json")
    try Data("audio".utf8).write(to: audioFile)
    try Data("result".utf8).write(to: resultFile)
    try eraseAuthority.clear(verifiedActiveTakeID: "active-for-erasure")
    try TakeJournal(directory: eraseDirectory).transaction { record, save in
      var previousState = try JSONDecoder().decode(TakeAuthority.State.self, from: record!.payload)
      previousState.takes[0].erasurePending = nil
      try save(JSONEncoder().encode(previousState))
    }
    _ = try eraseAuthority.createTake(id: "new-after-erasure")
    do {
      try eraseAuthority.confirmErasure(takeID: "active-for-erasure", verifyAbsent: { true })
      preconditionFailure("An active capture's erasure was acknowledged")
    } catch TakeAuthority.AuthorityError.blocked {}
    func oldFilesAbsent() -> Bool {
      !FileManager.default.fileExists(atPath: audioFile.path) && !FileManager.default.fileExists(atPath: resultFile.path)
    }
    do {
      try eraseAuthority.confirmErasure(takeID: "old-take-for-erasure", verifyAbsent: oldFilesAbsent)
      preconditionFailure("Existing files were acknowledged as erased")
    } catch TakeAuthority.AuthorityError.blocked {}
    do {
      try eraseAuthority.confirmErasure(takeID: "old-take-for-erasure", verifyAbsent: { throw NSError(domain: "erase-check", code: 1) })
      preconditionFailure("An unreadable erasure check was acknowledged")
    } catch let error as NSError where error.domain == "erase-check" {}
    let eraseReopened = TakeAuthority(journal: TakeJournal(directory: eraseDirectory))
    let firstPending = try eraseReopened.pendingErasures()
    precondition(firstPending == ["old-take-for-erasure"], "Clear did not retain the erasure obligation")
    try FileManager.default.removeItem(at: audioFile)
    do {
      try eraseReopened.confirmErasure(takeID: "old-take-for-erasure", verifyAbsent: oldFilesAbsent)
      preconditionFailure("A remaining result was acknowledged as erased")
    } catch TakeAuthority.AuthorityError.blocked {}
    try FileManager.default.removeItem(at: resultFile)
    try eraseReopened.confirmErasure(takeID: "old-take-for-erasure", verifyAbsent: oldFilesAbsent)
    let confirmedPending = try TakeAuthority(journal: TakeJournal(directory: eraseDirectory)).pendingErasures()
    precondition(confirmedPending.isEmpty, "Verified erasure was not acknowledged durably")
    try eraseReopened.confirmErasure(takeID: "old-take-for-erasure", verifyAbsent: { false })
    try eraseReopened.clear(verifiedActiveTakeID: "active-for-erasure")
    let repeatedPending = try eraseReopened.pendingErasures()
    precondition(repeatedPending == ["new-after-erasure"], "Repeated Clear rearmed a confirmed erasure or missed a newer take")
    try eraseReopened.clear(verifiedActiveTakeID: nil)
    let releasedPending = try eraseReopened.pendingErasures()
    precondition(releasedPending == ["active-for-erasure", "new-after-erasure"], "A later Clear did not track the former active capture")
    let corruptDirectory = directory.appendingPathComponent("corrupt-erasure")
    try FileManager.default.createDirectory(at: corruptDirectory, withIntermediateDirectories: true)
    let corruptJournal = TakeJournal(directory: corruptDirectory)
    let corruptAuthority = TakeAuthority(journal: corruptJournal)
    _ = try corruptAuthority.createTake(id: "live-capture")
    try corruptJournal.transaction { record, save in
      var corruptState = try JSONDecoder().decode(TakeAuthority.State.self, from: record!.payload)
      corruptState.takes[0].erasurePending = true
      try save(JSONEncoder().encode(corruptState))
    }
    do {
      _ = try corruptAuthority.pendingErasures()
      preconditionFailure("A live capture appeared in a corrupt erasure queue")
    } catch TakeAuthority.AuthorityError.invalidState {}
    print("Take authority orders attempts, fences Clear and classifies complete Cloud manifests")
  }
}
