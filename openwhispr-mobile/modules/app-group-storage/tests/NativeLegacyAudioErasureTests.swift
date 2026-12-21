import Foundation
import Darwin

@main
struct NativeLegacyAudioErasureTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = root.appendingPathComponent("Caches")
    let managed = cache.appendingPathComponent("transcript-audio")
    let direct = root.appendingPathComponent("direct-dictations")
    try FileManager.default.createDirectory(at: managed, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let suite = "org.openwhispr.audio-proof.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let id = "1700000000000-abc"
    let retry = "\(id)-retry-1700000001234"
    let file = managed.appendingPathComponent("\(id).m4a")
    try Data("recording".utf8).write(to: file)
    func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value) }
    let history = try json([["id": id, "status": "completed"]])
    let historyWithAudio = try json([["id": id, "status": "completed", "audioUrl": file.absoluteString]])
    let beforeRevision = NativeLegacyAudioErasure.revision(history)
    defaults.set(file.absoluteString, forKey: "keyboard_upload_audio.\(retry)")
    defaults.set(String(data: try json(["version": 1, "jobIds": [retry]]), encoding: .utf8)!, forKey: "provider_pending_jobs")
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    _ = try authority.createTake(id: id)
    try authority.retainAudio(takeID: id, uri: file.absoluteString) {}
    _ = try authority.recordVerdict(takeID: id, ordinal: 0, verdict: .success(Data("finished".utf8)))
    let winner = try authority.winner(takeID: id)!
    try authority.acknowledgeHistory(takeID: id, version: winner.version)
    let guarder = NativeLegacyAudioErasure(authority: authority, defaults: defaults, directory: root,
                                          appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      try guarder.begin(id: id, version: winner.version, history: history, revision: "stale-revision") { _, _ in
        preconditionFailure("A stale History revision reached deletion")
      }
      preconditionFailure("A stale History revision passed the ownership proof")
    } catch TakeAuthority.AuthorityError.blocked {}
    let lock = open(root.appendingPathComponent("\(suite).handoff.lock").path, O_CREAT | O_RDWR, 0o600)
    precondition(lock >= 0 && flock(lock, LOCK_EX) == 0)
    do {
      try guarder.begin(id: id, version: winner.version, history: history, revision: beforeRevision) { _, _ in
        preconditionFailure("Deletion ran while the legacy handoff lock was held")
      }
      preconditionFailure("The legacy handoff lock was ignored")
    } catch TakeJournal.JournalError.lockUnavailable {}
    flock(lock, LOCK_UN)
    close(lock)
    do {
      try guarder.begin(id: id, version: winner.version, history: history, revision: beforeRevision) { _, _ in
        preconditionFailure("An active Retry reached recording deletion")
      }
      preconditionFailure("An active Retry passed its ownership proof")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    precondition(FileManager.default.fileExists(atPath: file.path))
    defaults.removeObject(forKey: "keyboard_upload_audio.\(retry)")
    defaults.removeObject(forKey: "provider_pending_jobs")
    let handoff = root.appendingPathComponent("\(suite).keyboard_unsaved_takes")
    try json([["jobId": id, "row": ["id": id, "audioUrl": file.absoluteString, "text": "kept transcript"]]]).write(to: handoff)
    do {
      try guarder.begin(id: id, version: winner.version, history: history, revision: beforeRevision) { _, _ in
        preconditionFailure("An unretired handoff reached recording deletion")
      }
      preconditionFailure("An unretired handoff passed the automatic release proof")
    } catch TakeAuthority.AuthorityError.blocked {}
    try FileManager.default.removeItem(at: handoff)
    do {
      try guarder.begin(id: id, version: winner.version, history: historyWithAudio, revision: NativeLegacyAudioErasure.revision(historyWithAudio)) { _, _ in
        preconditionFailure("A History audio reference reached recording deletion")
      }
      preconditionFailure("A History audio reference passed the automatic release proof")
    } catch TakeAuthority.AuthorityError.blocked {}
    enum Interruption: Error { case afterDelete }
    do {
      try guarder.begin(id: id, version: winner.version, history: history, revision: beforeRevision) { uri, _ in
        try FileManager.default.removeItem(at: URL(string: uri)!)
        throw Interruption.afterDelete
      }
      preconditionFailure("The simulated interruption did not occur")
    } catch Interruption.afterDelete {}
    let restarted = TakeAuthority(journal: TakeJournal(directory: root))
    let recovered = NativeLegacyAudioErasure(authority: restarted, defaults: defaults, directory: root,
                                            appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      try recovered.finish(id: id, history: historyWithAudio, revision: NativeLegacyAudioErasure.revision(historyWithAudio), retire: { _, _ in
        preconditionFailure("A remaining History audio reference was retired")
      }, verifyAbsent: { _, _ in true })
      preconditionFailure("History still names the erased recording")
    } catch TakeAuthority.AuthorityError.blocked {}
    var retired: [String] = []
    let historyAfter = try json([["id": id, "status": "completed"]])
    try recovered.finish(id: id, history: historyAfter, revision: NativeLegacyAudioErasure.revision(historyAfter), retire: { ids, _ in
      retired = ids
    }, verifyAbsent: { uri, _ in !FileManager.default.fileExists(atPath: URL(string: uri)!.path) })
    let remaining = try restarted.retainedAudio(takeID: id)
    precondition(retired == [id] && remaining == nil, "The interrupted erasure did not retire after absence was checked")
    let sourceID = "1700000000001-source"
    let sourceRetry = "\(sourceID)-retry-1700000001234"
    let sourceDirectory = root.appendingPathComponent("tmp")
    try FileManager.default.createDirectory(at: sourceDirectory, withIntermediateDirectories: true)
    let sourceFile = sourceDirectory.appendingPathComponent("openwhispr_recording_1700000000001.m4a")
    let sourceCopy = cache.appendingPathComponent("transcript-audio/\(sourceID).m4a")
    try Data("original".utf8).write(to: sourceFile)
    try Data("retained".utf8).write(to: sourceCopy)
    _ = try restarted.createTake(id: sourceID)
    try restarted.retainAudio(takeID: sourceID, uri: sourceCopy.absoluteString, sourceURI: sourceFile.absoluteString) {}
    _ = try restarted.recordVerdict(takeID: sourceID, ordinal: 0, verdict: .success(Data("source winner".utf8)))
    let sourceWinner = try restarted.winner(takeID: sourceID)!
    try restarted.acknowledgeHistory(takeID: sourceID, version: sourceWinner.version)
    defaults.set(sourceFile.absoluteString, forKey: "keyboard_upload_audio.\(sourceRetry)")
    let emptyHistory = try json([])
    let emptyRevision = NativeLegacyAudioErasure.revision(emptyHistory)
    do {
      try recovered.begin(id: sourceID, version: sourceWinner.version, history: emptyHistory, revision: emptyRevision) { _, _ in
        preconditionFailure("A Retry's original source reached recording deletion")
      }
      preconditionFailure("A Retry's original source passed the ownership proof")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    precondition(FileManager.default.fileExists(atPath: sourceFile.path))
    defaults.removeObject(forKey: "keyboard_upload_audio.\(sourceRetry)")
    try recovered.begin(id: sourceID, version: sourceWinner.version, history: emptyHistory, revision: emptyRevision) { uri, source in
      try FileManager.default.removeItem(at: URL(string: uri)!)
      try FileManager.default.removeItem(at: URL(string: source!)!)
    }
    try recovered.finish(id: sourceID, history: emptyHistory, revision: emptyRevision, retire: { _, _ in }, verifyAbsent: { uri, source in
      !FileManager.default.fileExists(atPath: URL(string: uri)!.path) && !FileManager.default.fileExists(atPath: URL(string: source!)!.path)
    })
    let otherID = "1700000000002-other"
    let otherCopy = cache.appendingPathComponent("transcript-audio/\(otherID).m4a")
    try Data("other".utf8).write(to: otherCopy)
    _ = try restarted.createTake(id: otherID)
    try restarted.retainAudio(takeID: otherID, uri: otherCopy.absoluteString, sourceURI: sourceFile.absoluteString) {}
    let conflictingID = "1700000000003-conflict"
    let conflictingCopy = cache.appendingPathComponent("transcript-audio/\(conflictingID).m4a")
    try Data("conflict".utf8).write(to: conflictingCopy)
    _ = try restarted.createTake(id: conflictingID)
    try restarted.retainAudio(takeID: conflictingID, uri: conflictingCopy.absoluteString, sourceURI: sourceFile.absoluteString) {}
    _ = try restarted.recordVerdict(takeID: otherID, ordinal: 0, verdict: .success(Data("finished".utf8)))
    let otherWinner = try restarted.winner(takeID: otherID)!
    try restarted.acknowledgeHistory(takeID: otherID, version: otherWinner.version)
    do {
      try recovered.begin(id: otherID, version: otherWinner.version, history: emptyHistory, revision: emptyRevision) { _, _ in
        preconditionFailure("A shared native source reached deletion")
      }
      preconditionFailure("A shared native source passed ownership proof")
    } catch LegacyAudioOwnership.ProofError.conflicting {}
    try FileManager.default.createDirectory(at: direct, withIntermediateDirectories: true)
    let directID = "dcov1"
    _ = try restarted.createTake(id: directID, directOutbox: true)
    try restarted.cancel(takeID: directID)
    let directNames = ["json", "m4a", "pcm", "partial.m4a"].map { "\(directID).\($0)" }
    func writeDirect() throws {
      try json(["jobId": directID, "status": "failed"]).write(to: direct.appendingPathComponent("\(directID).json"))
      for name in directNames where !name.hasSuffix(".json") { try Data("direct".utf8).write(to: direct.appendingPathComponent(name)) }
    }
    try writeDirect()
    let outbox = DirectOutboxErasure(directory: direct, authority: restarted)
    let directReference = try json([["id": "1700000000009-holder", "status": "completed",
                                     "audioUrl": direct.appendingPathComponent("\(directID).m4a").absoluteString]])
    do {
      try recovered.eraseDirect(history: directReference, revision: NativeLegacyAudioErasure.revision(directReference), outbox: outbox)
      preconditionFailure("Another owner's History reference did not block direct erasure")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    for name in directNames { precondition(FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path), "A blocked proof deleted \(name)") }
    do {
      try recovered.eraseDirect(history: emptyHistory, revision: "stale", outbox: outbox)
      preconditionFailure("A stale History revision reached direct deletion")
    } catch TakeAuthority.AuthorityError.blocked {}
    for name in directNames { precondition(FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path)) }
    let companionOnly = try json([["id": "1700000000010-holder", "status": "completed",
                                   "audioUrl": direct.appendingPathComponent("\(directID).partial.m4a").absoluteString]])
    do {
      try recovered.eraseDirect(history: companionOnly, revision: NativeLegacyAudioErasure.revision(companionOnly), outbox: outbox)
      preconditionFailure("A companion-file reference did not claim the whole direct group")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    for name in directNames { precondition(FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path)) }
    try recovered.eraseDirect(history: emptyHistory, revision: emptyRevision, outbox: outbox)
    for name in directNames { precondition(!FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path), "\(name) survived proven erasure") }
    // Clear: covered audio goes only after the proof, and a refusal keeps files and obligation.
    let clearRoot = root.appendingPathComponent("clear-journal")
    try FileManager.default.createDirectory(at: clearRoot, withIntermediateDirectories: true)
    let clearAuthority = TakeAuthority(journal: TakeJournal(directory: clearRoot))
    let clearGuarder = NativeLegacyAudioErasure(authority: clearAuthority, defaults: defaults, directory: clearRoot,
                                                appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let clearAudio = NativeRetainedAudio(authority: clearAuthority, cacheDirectory: cache, directDirectory: direct)
    let clearOwned = managed.appendingPathComponent("1700000000020-clear.m4a")
    let clearHeld = managed.appendingPathComponent("1700000000021-held.m4a")
    for (takeID, url) in [("1700000000020-clear", clearOwned), ("1700000000021-held", clearHeld)] {
      _ = try clearAuthority.createTake(id: takeID)
      try Data("audio".utf8).write(to: url)
      try clearAuthority.retainAudio(takeID: takeID, uri: url.absoluteString) {}
    }
    try clearAuthority.clear(verifiedActiveTakeID: nil)
    let heldByOther = try json([["id": "1700000000099-other", "status": "completed", "audioUrl": clearHeld.absoluteString]])
    let heldRefused = try clearGuarder.erasePending(history: heldByOther, revision: NativeLegacyAudioErasure.revision(heldByOther), audio: clearAudio, retire: { _ in })
    precondition(heldRefused == ["1700000000021-held"], "Another owner's History reference did not refuse Clear erasure: \(heldRefused)")
    precondition(FileManager.default.fileExists(atPath: clearHeld.path), "A refused Clear erasure deleted the held audio")
    precondition(!FileManager.default.fileExists(atPath: clearOwned.path), "Clear erasure left proven audio behind")
    let pendingHeld = try clearAuthority.pendingErasures()
    precondition(pendingHeld == ["1700000000021-held"], "A refused take lost its erasure obligation")
    do {
      _ = try clearGuarder.erasePending(history: emptyHistory, revision: "stale", audio: clearAudio, retire: { _ in })
      preconditionFailure("A stale History revision reached Clear erasure")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(FileManager.default.fileExists(atPath: clearHeld.path))
    let clearRefused = try clearGuarder.erasePending(history: emptyHistory, revision: emptyRevision, audio: clearAudio, retire: { _ in })
    precondition(clearRefused.isEmpty && !FileManager.default.fileExists(atPath: clearHeld.path))
    let pendingDone = try clearAuthority.pendingErasures()
    precondition(pendingDone.isEmpty, "Verified erasure left its obligation pending")
    // Direct group: a pending record or a live sibling retry holds the files of its owner.
    let liveRoot = root.appendingPathComponent("live-journal")
    try FileManager.default.createDirectory(at: liveRoot, withIntermediateDirectories: true)
    let liveAuthority = TakeAuthority(journal: TakeJournal(directory: liveRoot))
    let liveGuarder = NativeLegacyAudioErasure(authority: liveAuthority, defaults: defaults, directory: liveRoot,
                                               appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let liveID = "dlive1"
    _ = try liveAuthority.createTake(id: liveID)
    try liveAuthority.cancel(takeID: liveID)
    _ = try liveAuthority.createTake(id: "\(liveID)-retry-1700000001234")
    try liveAuthority.retainAudio(takeID: "\(liveID)-retry-1700000001234", uri: direct.appendingPathComponent("\(liveID).m4a").absoluteString) {}
    let liveFiles = ["\(liveID).m4a", "\(liveID).pcm"].map { direct.appendingPathComponent($0) }
    for file in liveFiles { try Data("direct".utf8).write(to: file) }
    let liveOutbox = DirectOutboxErasure(directory: direct, authority: liveAuthority)
    do {
      try liveGuarder.eraseDirect(history: emptyHistory, revision: emptyRevision, outbox: liveOutbox)
      preconditionFailure("A live sibling retry's recording was erased")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    for file in liveFiles { precondition(FileManager.default.fileExists(atPath: file.path), "\(file.lastPathComponent) was erased under a live sibling") }
    try json(["jobId": liveID, "status": "pending", "audioUrl": liveFiles[0].absoluteString]).write(to: direct.appendingPathComponent("\(liveID).json"))
    try liveAuthority.cancel(takeID: "\(liveID)-retry-1700000001234")
    do {
      try liveGuarder.eraseDirect(history: emptyHistory, revision: emptyRevision, outbox: liveOutbox)
      preconditionFailure("A pending direct record's recording was erased")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    for file in liveFiles { precondition(FileManager.default.fileExists(atPath: file.path)) }
    try FileManager.default.removeItem(at: direct.appendingPathComponent("\(liveID).json"))
    try liveGuarder.eraseDirect(history: emptyHistory, revision: emptyRevision, outbox: liveOutbox)
    for file in liveFiles { precondition(!FileManager.default.fileExists(atPath: file.path)) }

    // Legacy retirement runs under the lock and keeps the records of a refused or still-present owner.
    let retireRoot = root.appendingPathComponent("retire-journal")
    try FileManager.default.createDirectory(at: retireRoot, withIntermediateDirectories: true)
    let retireAuthority = TakeAuthority(journal: TakeJournal(directory: retireRoot))
    let retireGuarder = NativeLegacyAudioErasure(authority: retireAuthority, defaults: defaults, directory: retireRoot,
                                                 appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let retireAudio = NativeRetainedAudio(authority: retireAuthority, cacheDirectory: cache, directDirectory: direct)
    let goneID = "1700000000030-gone"
    let strayID = "1700000000031-stray"
    let gone = managed.appendingPathComponent("\(goneID).m4a")
    let strayOwn = managed.appendingPathComponent("\(strayID).m4a")
    let strayOther = managed.appendingPathComponent("\(strayID)-extra.m4a")
    for (takeID, url) in [(goneID, gone), (strayID, strayOwn)] {
      _ = try retireAuthority.createTake(id: takeID)
      try Data("audio".utf8).write(to: url)
      try retireAuthority.retainAudio(takeID: takeID, uri: url.absoluteString) {}
    }
    try Data("left behind".utf8).write(to: strayOther)
    try json([["jobId": strayID, "audioUrl": strayOther.absoluteString]])
      .write(to: retireRoot.appendingPathComponent("\(suite).keyboard_unsaved_takes"))
    try retireAuthority.clear(verifiedActiveTakeID: nil)
    var retiredKeep: Set<String>?
    let retireRefused = try retireGuarder.erasePending(history: emptyHistory, revision: emptyRevision, audio: retireAudio) { retiredKeep = $0 }
    precondition(retireRefused.isEmpty, "Erasure of unheld audio was refused: \(retireRefused)")
    precondition(retiredKeep == [strayID], "Retirement kept \(String(describing: retiredKeep)) instead of the owner whose handoff audio is still on disk")
    let handoffUris = try retireGuarder.handoffAudio(history: emptyHistory)
    precondition(handoffUris.map(\.id) == [strayID] && handoffUris[0].uri == strayOther.absoluteString, "Handoff audio was not inventoried for staging")
    // A live sibling retry's direct file holds the covered take's group, on begin as on eraseDirect.
    let siblingRoot = root.appendingPathComponent("sibling-journal")
    try FileManager.default.createDirectory(at: siblingRoot, withIntermediateDirectories: true)
    let siblingAuthority = TakeAuthority(journal: TakeJournal(directory: siblingRoot))
    let siblingGuarder = NativeLegacyAudioErasure(authority: siblingAuthority, defaults: defaults, directory: siblingRoot,
                                                  appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let coveredID = "1700000000050-dir"
    _ = try siblingAuthority.createTake(id: coveredID)
    try siblingAuthority.retainAudio(takeID: coveredID, uri: direct.appendingPathComponent("\(coveredID).m4a").absoluteString) {}
    try siblingAuthority.cancel(takeID: coveredID)
    _ = try siblingAuthority.createTake(id: "\(coveredID)-retry-1700000001234")
    try siblingAuthority.retainAudio(takeID: "\(coveredID)-retry-1700000001234", uri: direct.appendingPathComponent("\(coveredID).pcm").absoluteString) {}
    do {
      try siblingGuarder.begin(id: coveredID, version: nil, history: emptyHistory, revision: emptyRevision) { _, _ in
        preconditionFailure("A live sibling's companion file reached deletion")
      }
      preconditionFailure("A live sibling's companion file passed the proof")
    } catch LegacyAudioOwnership.ProofError.inUse {}

    // Handoff audio with a bare or old-container path is rebased, staged and erased with its records retired.
    let e2eRoot = root.appendingPathComponent("e2e-journal")
    try FileManager.default.createDirectory(at: e2eRoot, withIntermediateDirectories: true)
    let e2eAuthority = TakeAuthority(journal: TakeJournal(directory: e2eRoot))
    let e2eGuarder = NativeLegacyAudioErasure(authority: e2eAuthority, defaults: defaults, directory: e2eRoot,
                                              appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let e2eAudio = NativeRetainedAudio(authority: e2eAuthority, cacheDirectory: cache, directDirectory: direct)
    let nativeCovered = "1700000000060-native"
    let legacyCovered = "1700000000061-legacy"
    _ = try e2eAuthority.createTake(id: nativeCovered)
    try e2eAuthority.clear(verifiedActiveTake: { nil }, legacyIDs: { [legacyCovered] })
    let legacyFile = managed.appendingPathComponent("\(legacyCovered).m4a")
    try Data("handoff audio".utf8).write(to: legacyFile)
    try json([["jobId": legacyCovered, "audioUrl": "/var/old/Library/Caches/transcript-audio/\(legacyCovered).m4a"],
              ["jobId": nativeCovered, "audioUrl": "/var/old/Library/Caches/transcript-audio/\(nativeCovered).m4a"]])
      .write(to: e2eRoot.appendingPathComponent("\(suite).keyboard_unsaved_takes"))
    let staged = try e2eGuarder.handoffAudio(history: emptyHistory)
    precondition(staged.first(where: { $0.id == legacyCovered })?.uri == legacyFile.absoluteString, "Handoff audio was not rebased into the cache folder")
    try e2eGuarder.withLegacyLock {
      try LegacyCloudRecovery.stageCovered(authority: e2eAuthority, file: e2eRoot.appendingPathComponent("\(suite).keyboard_cloud_recovery"),
                                           cacheDirectory: cache, handoffAudio: { staged }) { [legacyCovered, nativeCovered] }
    }
    var retiredOwners: Set<String>?
    let e2eRefused = try e2eGuarder.erasePending(history: emptyHistory, revision: emptyRevision, audio: e2eAudio) { retiredOwners = $0 }
    precondition(e2eRefused.isEmpty, "Staged handoff audio was refused: \(e2eRefused)")
    precondition(!FileManager.default.fileExists(atPath: legacyFile.path), "Staged handoff audio survived its verified erasure")
    precondition(retiredOwners == [], "Records stayed after their audio was verified absent: \(String(describing: retiredOwners))")

    // A live acknowledged direct winner releases its own direct group; its own id is not another holder.
    let ownRoot = root.appendingPathComponent("own-journal")
    try FileManager.default.createDirectory(at: ownRoot, withIntermediateDirectories: true)
    let ownAuthority = TakeAuthority(journal: TakeJournal(directory: ownRoot))
    let ownGuarder = NativeLegacyAudioErasure(authority: ownAuthority, defaults: defaults, directory: ownRoot,
                                              appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let ownID = "1700000000070-own"
    let ownFile = direct.appendingPathComponent("\(ownID).m4a")
    try Data("own".utf8).write(to: ownFile)
    _ = try ownAuthority.createTake(id: ownID, directOutbox: true)
    try ownAuthority.retainAudio(takeID: ownID, uri: ownFile.absoluteString) {}
    _ = try ownAuthority.recordVerdict(takeID: ownID, ordinal: 0, verdict: .success(Data("text".utf8)))
    let ownWinner = try ownAuthority.winner(takeID: ownID)!
    try ownAuthority.acknowledgeHistory(takeID: ownID, version: ownWinner.version)
    var ownErased = false
    try ownGuarder.begin(id: ownID, version: ownWinner.version, history: emptyHistory, revision: emptyRevision) { _, _ in ownErased = true }
    precondition(ownErased, "A live acknowledged direct winner could not release its own audio")

    // A drained job's files go only when no other record names any file of its group.
    let jobRoot = root.appendingPathComponent("job-journal")
    try FileManager.default.createDirectory(at: jobRoot, withIntermediateDirectories: true)
    let jobAuthority = TakeAuthority(journal: TakeJournal(directory: jobRoot))
    let jobGuarder = NativeLegacyAudioErasure(authority: jobAuthority, defaults: defaults, directory: jobRoot,
                                              appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let jobID = "1700000000071-job"
    let jobNames = ["json", "m4a", "pcm"].map { "\(jobID).\($0)" }
    for name in jobNames { try (name.hasSuffix(".json") ? json(["jobId": jobID, "status": "failed"]) : Data("job".utf8)).write(to: direct.appendingPathComponent(name)) }
    let jobOutbox = DirectOutboxErasure(directory: direct, authority: jobAuthority)
    let legacyRow = try json([["id": jobID, "status": "failed", "audioUrl": direct.appendingPathComponent("\(jobID).m4a").absoluteString]])
    do {
      try jobGuarder.eraseDirectJob(id: jobID, history: legacyRow, revision: NativeLegacyAudioErasure.revision(legacyRow), outbox: jobOutbox)
      preconditionFailure("A failed legacy History row's recording was erased unproved")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    for name in jobNames { precondition(FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path), "A refused proof deleted \(name)") }
    do {
      try jobGuarder.eraseDirectJob(id: jobID, history: emptyHistory, revision: "stale", outbox: jobOutbox)
      preconditionFailure("A stale History revision reached a drained job")
    } catch TakeAuthority.AuthorityError.blocked {}
    try jobGuarder.eraseDirectJob(id: jobID, history: emptyHistory, revision: emptyRevision, outbox: jobOutbox)
    for name in jobNames { precondition(!FileManager.default.fileExists(atPath: direct.appendingPathComponent(name).path), "\(name) survived a proven drain") }

    // An old-container handoff record whose audio still sits in the rebased cache folder keeps its owner.
    let rebaseRoot = root.appendingPathComponent("rebase-journal")
    try FileManager.default.createDirectory(at: rebaseRoot, withIntermediateDirectories: true)
    let rebaseAuthority = TakeAuthority(journal: TakeJournal(directory: rebaseRoot))
    let rebaseGuarder = NativeLegacyAudioErasure(authority: rebaseAuthority, defaults: defaults, directory: rebaseRoot,
                                                 appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let rebaseAudio = NativeRetainedAudio(authority: rebaseAuthority, cacheDirectory: cache, directDirectory: direct)
    let rebaseID = "1700000000072-rebase"
    _ = try rebaseAuthority.createTake(id: rebaseID)
    try rebaseAuthority.clear(verifiedActiveTakeID: nil)
    let rebased = managed.appendingPathComponent("\(rebaseID).m4a")
    try Data("survivor".utf8).write(to: rebased)
    try json([["jobId": rebaseID, "audioUrl": "file:///var/old/Library/Caches/transcript-audio/\(rebaseID).m4a"]])
      .write(to: rebaseRoot.appendingPathComponent("\(suite).keyboard_unsaved_takes"))
    var rebaseKeep: Set<String>?
    _ = try rebaseGuarder.erasePending(history: emptyHistory, revision: emptyRevision, audio: rebaseAudio) { rebaseKeep = $0 }
    let rebaseOwner = try LegacyAudioOwnership.owner(rebaseID)
    precondition(rebaseKeep == [rebaseOwner], "Retirement dropped a record whose rebased audio is still on disk: \(String(describing: rebaseKeep))")

    print("Fence-bound inventory blocks a pending Retry and recovers interrupted erasure")
  }
}
