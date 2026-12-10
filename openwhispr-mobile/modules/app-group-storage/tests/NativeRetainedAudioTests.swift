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
    try authority.clear(verifiedActiveTakeID: nil)
    let erasure = try authority.erasureAudio(takeID: "take-42")
    precondition(erasure == retained)
    do {
      _ = try audio.retain(takeID: "take-42", source: source, extension: "m4a")
      preconditionFailure("A cleared take copied audio")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(FileManager.default.fileExists(atPath: retainedURL.path))
    print("Native retained audio copies atomically under the take fence")
  }
}
