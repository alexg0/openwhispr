import Foundation

/// The production erasure path for suites that own file removal: begin and finish under the take
/// authority with the recording removed between them. Ownership proof is tested in
/// NativeLegacyAudioErasureTests; these suites assert what happens to the files.
enum VerifiedRelease {
  static func release(_ audio: NativeRetainedAudio, _ authority: TakeAuthority, _ id: String, _ version: String?) throws -> Bool {
    var removed = false
    _ = try authority.beginAudioErasure(takeID: id, winnerVersion: version, historyRevision: "revision",
                                        proof: { _, _, _, _ in [id] },
                                        erase: { uri, source in removed = try audio.removeAudio(uri: uri, source: source) })
    guard removed else { return false }
    try authority.finishAudioErasure(takeID: id, historyRevision: "revision", proof: { _, _, _, _ in [id] },
                                     retire: { _, _ in }, verifyAbsent: { try audio.audioAbsent(uri: $0, source: $1) })
    return true
  }

  static func erasePending(_ audio: NativeRetainedAudio, _ authority: TakeAuthority) throws -> [String] {
    var refused: [String] = []
    for id in try authority.pendingErasures() {
      do { if try !release(audio, authority, id, nil) { refused.append(id) } } catch { refused.append(id) }
    }
    return refused
  }
}
