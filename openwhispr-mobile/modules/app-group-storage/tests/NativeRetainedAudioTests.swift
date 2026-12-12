import Foundation

@main
struct NativeRetainedAudioTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let audio = NativeRetainedAudio(authority: authority, cacheDirectory: root)
    let source = URL(fileURLWithPath: #filePath)
    _ = try authority.createTake(id: "take-42")
    let retained = try audio.retain(takeID: "take-42", source: source, extension: "m4a")
    guard let retainedURL = URL(string: retained) else { preconditionFailure("Invalid retained URL") }
    precondition(FileManager.default.contentsEqual(atPath: source.path, andPath: retainedURL.path))
    let absentBeforeRelease = try audio.audioAbsent(uri: retained, source: nil)
    precondition(!absentBeforeRelease && FileManager.default.fileExists(atPath: retainedURL.path), "An absence check removed a retained recording")
    let second = try audio.retain(takeID: "take-42", source: source, extension: "m4a")
    precondition(second == retained)
    do {
      _ = try audio.retain(takeID: "take-42", source: root.appendingPathComponent("other"), extension: "m4a")
      preconditionFailure("Existing audio was replaced with another source")
    } catch NativeRetainedAudio.AudioError.conflictingAudio {}
    _ = try authority.createTake(id: "../escape")
    do {
      _ = try audio.retain(takeID: "../escape", source: source, extension: "m4a")
      preconditionFailure("A take ID escaped the audio directory")
    } catch NativeRetainedAudio.AudioError.invalidPath {}
    let temp = root.appendingPathComponent("temporary", isDirectory: true)
    try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
    let ownedSource = temp.appendingPathComponent("openwhispr_recording_42.m4a")
    try FileManager.default.copyItem(at: source, to: ownedSource)
    let ownedAudio = NativeRetainedAudio(authority: authority, cacheDirectory: root, temporaryDirectory: temp)
    _ = try authority.createTake(id: "owned-take")
    let ownedRetained = try ownedAudio.retain(takeID: "owned-take", source: ownedSource, extension: "m4a")
    let selectedSource = temp.appendingPathComponent("openwhispr_recording_selected.m4a")
    try FileManager.default.copyItem(at: source, to: selectedSource)
    _ = try authority.createTake(id: "selected-file")
    let selectedRetained = try ownedAudio.retain(takeID: "selected-file", source: selectedSource, extension: "m4a", preserveSource: true)
    _ = try authority.recordVerdict(takeID: "selected-file", ordinal: 0, verdict: .success(Data("transcript".utf8)))
    let selectedWinner = try authority.winner(takeID: "selected-file")!
    try authority.acknowledgeHistory(takeID: "selected-file", version: selectedWinner.version)
    let selectedReleased = try VerifiedRelease.release(ownedAudio, authority, "selected-file", selectedWinner.version)
    precondition(selectedReleased && FileManager.default.fileExists(atPath: selectedSource.path), "Releasing a selected file erased its source")
    precondition(!FileManager.default.fileExists(atPath: URL(string: selectedRetained)!.path), "The retained copy was not released")
    let pickerDirectory = root.appendingPathComponent("DocumentPicker", isDirectory: true)
    try FileManager.default.createDirectory(at: pickerDirectory, withIntermediateDirectories: true)
    let pickerCopy = pickerDirectory.appendingPathComponent("A712D480-28A2-410A-9533-6A0D6283EDE5.m4a")
    try FileManager.default.copyItem(at: source, to: pickerCopy)
    _ = try authority.createTake(id: "picker-file")
    let pickerRetained = try ownedAudio.retain(takeID: "picker-file", source: pickerCopy, extension: "m4a", preserveSource: true)
    _ = try authority.recordVerdict(takeID: "picker-file", ordinal: 0, verdict: .success(Data("transcript".utf8)))
    let pickerWinner = try authority.winner(takeID: "picker-file")!
    try authority.acknowledgeHistory(takeID: "picker-file", version: pickerWinner.version)
    let pickerReleased = try VerifiedRelease.release(ownedAudio, authority, "picker-file", pickerWinner.version)
    precondition(pickerReleased && !FileManager.default.fileExists(atPath: pickerCopy.path), "The app's picker copy survived release")
    precondition(!FileManager.default.fileExists(atPath: URL(string: pickerRetained)!.path), "The retained picker copy survived release")
    let releaseSource = temp.appendingPathComponent("openwhispr_recording_43.m4a")
    try FileManager.default.copyItem(at: source, to: releaseSource)
    _ = try authority.createTake(id: "released-take")
    let releaseRetained = try ownedAudio.retain(takeID: "released-take", source: releaseSource, extension: "m4a")
    _ = try authority.recordVerdict(takeID: "released-take", ordinal: 0, verdict: .success(Data("transcript".utf8)))
    let winner = try authority.winner(takeID: "released-take")!
    do {
      _ = try VerifiedRelease.release(ownedAudio, authority, "released-take", winner.version)
      preconditionFailure("Audio was released before History acknowledged the winner")
    } catch TakeAuthority.AuthorityError.blocked {}
    try authority.acknowledgeHistory(takeID: "released-take", version: winner.version)
    do {
      _ = try VerifiedRelease.release(ownedAudio, authority, "released-take", "another-version")
      preconditionFailure("A different winner released the audio")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(FileManager.default.fileExists(atPath: releaseSource.path))
    let released = try VerifiedRelease.release(ownedAudio, authority, "released-take", winner.version)
    precondition(released && !FileManager.default.fileExists(atPath: releaseSource.path))
    precondition(!FileManager.default.fileExists(atPath: URL(string: releaseRetained)!.path))
    let absentAfterRelease = try ownedAudio.audioAbsent(uri: releaseRetained, source: releaseSource.absoluteString)
    precondition(absentAfterRelease, "An erased recording was not recognized as absent")
    do {
      _ = try VerifiedRelease.release(ownedAudio, authority, "released-take", winner.version)
      preconditionFailure("A released take's audio was released a second time")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try authority.createTake(id: "silent-take")
    let silentRetained = try ownedAudio.retain(takeID: "silent-take", source: source, extension: "m4a")
    try authority.bindAttemptProvider(takeID: "silent-take", ordinal: 0, provider: .local)
    _ = try authority.recordVerdict(takeID: "silent-take", ordinal: 0, verdict: .silence)
    let silentWinner = try authority.winner(takeID: "silent-take")!
    precondition(silentWinner.silent && !silentWinner.historyAcknowledged)
    let silentReleased = try VerifiedRelease.release(ownedAudio, authority, "silent-take", silentWinner.version)
    precondition(silentReleased && !FileManager.default.fileExists(atPath: URL(string: silentRetained)!.path))
    let directDirectory = root.appendingPathComponent("direct-dictations", isDirectory: true)
    try FileManager.default.createDirectory(at: directDirectory, withIntermediateDirectories: true)
    let directAudio = NativeRetainedAudio(authority: authority, cacheDirectory: root, directDirectory: directDirectory)
    _ = try authority.createTake(id: "direct-take")
    let directFile = directDirectory.appendingPathComponent("direct-take.m4a")
    let directManifest = directDirectory.appendingPathComponent("direct-take.json")
    try Data("recording".utf8).write(to: directFile)
    try Data("record".utf8).write(to: directManifest)
    try authority.retainAudio(takeID: "direct-take", uri: directFile.absoluteString) {}
    try authority.bindAttemptProvider(takeID: "direct-take", ordinal: 0, provider: .local)
    _ = try authority.recordVerdict(takeID: "direct-take", ordinal: 0, verdict: .success(Data("text".utf8)))
    let directWinner = try authority.winner(takeID: "direct-take")!
    do {
      _ = try VerifiedRelease.release(directAudio, authority, "direct-take", directWinner.version)
      preconditionFailure("Direct recording was erased before History acknowledged it")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(FileManager.default.fileExists(atPath: directFile.path))
    try authority.acknowledgeHistory(takeID: "direct-take", version: directWinner.version)
    let refusedDirect = NativeRetainedAudio(authority: authority, cacheDirectory: root, directDirectory: directDirectory,
      remove: { _ in throw NSError(domain: "DeleteRefused", code: 1) })
    let directRefused = try VerifiedRelease.release(refusedDirect, authority, "direct-take", directWinner.version)
    precondition(!directRefused && FileManager.default.fileExists(atPath: directFile.path), "Refused direct erasure was reported as complete")
    precondition(FileManager.default.fileExists(atPath: directManifest.path), "A refused direct erasure removed its manifest")
    let directReleased = try VerifiedRelease.release(directAudio, authority, "direct-take", directWinner.version)
    precondition(directReleased)
    precondition(!FileManager.default.fileExists(atPath: directFile.path), "Direct audio survived acknowledged release")
    precondition(!FileManager.default.fileExists(atPath: directManifest.path), "Direct manifest survived acknowledged release")
    _ = try authority.createTake(id: "second-covered-take")
    let secondRetained = try audio.retain(takeID: "second-covered-take", source: source, extension: "m4a")
    try authority.clear(verifiedActiveTakeID: nil)
    let selectivelyRefused = NativeRetainedAudio(authority: authority, cacheDirectory: root, temporaryDirectory: temp, remove: { url in
      if url == retainedURL { throw NSError(domain: "DeleteRefused", code: 1) }
      try FileManager.default.removeItem(at: url)
    })
    let refusedIDs = try VerifiedRelease.erasePending(selectivelyRefused, authority)
    precondition(refusedIDs.contains("take-42") && !refusedIDs.contains("second-covered-take"))
    precondition(FileManager.default.fileExists(atPath: retainedURL.path))
    precondition(!FileManager.default.fileExists(atPath: URL(string: secondRetained)!.path))
    let pendingAfterSweep = try authority.pendingErasures()
    precondition(pendingAfterSweep.contains("second-covered-take"), "Audio deletion alone must keep the wider erasure obligation")
    precondition(!refusedIDs.contains("owned-take") && !FileManager.default.fileExists(atPath: ownedSource.path), "The sweep left a covered take's source")
    precondition(!FileManager.default.fileExists(atPath: URL(string: ownedRetained)!.path))
    let erasure = try authority.erasureAudio(takeID: "take-42")
    precondition(erasure == retained)
    do {
      _ = try audio.retain(takeID: "take-42", source: source, extension: "m4a")
      preconditionFailure("A cleared take copied audio")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(FileManager.default.fileExists(atPath: retainedURL.path))
    enum DeleteFailure: Error { case refused }
    let refused = NativeRetainedAudio(authority: authority, cacheDirectory: root, remove: { _ in throw DeleteFailure.refused })
    let removedWhenRefused = try VerifiedRelease.release(refused, authority, "take-42", nil)
    precondition(!removedWhenRefused && FileManager.default.fileExists(atPath: retainedURL.path))
    let stillPending = try authority.pendingErasures()
    precondition(stillPending.contains("take-42"))
    let removed = try VerifiedRelease.release(audio, authority, "take-42", nil)
    precondition(removed && !FileManager.default.fileExists(atPath: retainedURL.path))
    let stillUnconfirmed = try authority.pendingErasures()
    precondition(stillUnconfirmed.contains("take-42"), "Audio removal alone must not acknowledge all erasure obligations")
    let sourceOnly = temp.appendingPathComponent("openwhispr_recording_source_only.m4a")
    try Data("source".utf8).write(to: sourceOnly)
    let sourceOnlyRemoved = try ownedAudio.removeAudio(uri: nil, source: sourceOnly.absoluteString)
    precondition(sourceOnlyRemoved, "A source-only recording was refused")
    precondition(!FileManager.default.fileExists(atPath: sourceOnly.path), "A source-only recording survived erasure")
    do {
      _ = try ownedAudio.removeAudio(uri: nil, source: "file:///private/var/other.m4a")
      preconditionFailure("A source outside the app's folders was removed")
    } catch NativeRetainedAudio.AudioError.invalidPath {}
    print("Native retained audio copies and erases under the take fence")
  }
}
