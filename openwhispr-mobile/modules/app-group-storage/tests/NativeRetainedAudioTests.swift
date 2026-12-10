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
    try authority.clear(verifiedActiveTakeID: nil)
    let erasedOwned = try ownedAudio.erase(takeID: "owned-take")
    precondition(erasedOwned && !FileManager.default.fileExists(atPath: ownedSource.path))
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
    let removedWhenRefused = try refused.erase(takeID: "take-42")
    precondition(!removedWhenRefused && FileManager.default.fileExists(atPath: retainedURL.path))
    let stillPending = try authority.pendingErasures()
    precondition(stillPending.contains("take-42"))
    let removed = try audio.erase(takeID: "take-42")
    precondition(removed && !FileManager.default.fileExists(atPath: retainedURL.path))
    let stillUnconfirmed = try authority.pendingErasures()
    precondition(stillUnconfirmed.contains("take-42"), "Audio removal alone must not acknowledge all erasure obligations")
    print("Native retained audio copies and erases under the take fence")
  }
}
