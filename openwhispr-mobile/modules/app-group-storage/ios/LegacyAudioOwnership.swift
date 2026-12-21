import Foundation

struct LegacyAudioReference {
  let id: String
  let uri: String
  let unsettled: Bool
  let retryableHistory: Bool
  var source: String = "unknown"
}

enum LegacyAudioOwnership {
  enum ProofError: Error { case unreadable, conflicting, inUse }

  static func owner(_ id: String) throws -> String {
    guard !id.isEmpty, id.utf8.count <= 128 else { throw ProofError.unreadable }
    guard let match = id.range(of: #"-retry-[0-9]+$"#, options: .regularExpression) else { return id }
    let original = String(id[..<match.lowerBound])
    guard !original.isEmpty else { throw ProofError.unreadable }
    return original
  }

  static func managedName(_ raw: String) throws -> String {
    let parsed = raw.hasPrefix("/") ? URL(fileURLWithPath: raw) : URL(string: raw)
    guard let url = parsed, url.isFileURL, url.query == nil, url.fragment == nil,
          !raw.contains("/../"),
          url.deletingLastPathComponent().lastPathComponent == "transcript-audio",
          ["Cache", "Caches", "cache", "caches"].contains(url.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent) else {
      throw ProofError.unreadable
    }
    let name = url.lastPathComponent
    let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
    guard !name.isEmpty, name != ".", name != "..", name.unicodeScalars.allSatisfy({ safe.contains($0) }) else { throw ProofError.unreadable }
    return name
  }

  static func ownershipKey(_ raw: String) throws -> String? {
    let parsed = raw.hasPrefix("/") ? URL(fileURLWithPath: raw) : URL(string: raw)
    guard let url = parsed, url.isFileURL, url.query == nil, url.fragment == nil,
          !raw.contains("/../") else { throw ProofError.unreadable }
    let parent = url.deletingLastPathComponent().lastPathComponent
    let name = url.lastPathComponent
    if parent == "transcript-audio" { return "history/" + (try managedName(raw)).lowercased() }
    let category: String
    if parent == "direct-dictations" { category = "direct" }
    else if parent == "tmp", name.hasPrefix("openwhispr_recording_") { category = "temporary" }
    else if parent == "DocumentPicker" { category = "picker" }
    else { return nil }
    guard !name.isEmpty, name != ".", name != ".." else { throw ProofError.unreadable }
    return category + "/" + name.lowercased()
  }

  static func verify(owner id: String, uri: String, references: [LegacyAudioReference]) throws -> [String] {
    let expectedOwner = try owner(id)
    guard let name = try ownershipKey(uri) else { throw ProofError.unreadable }
    var matchingIDs = Set<String>()
    for reference in references {
      guard try ownershipKey(reference.uri) == name else { continue }
      guard try owner(reference.id) == expectedOwner else { throw ProofError.conflicting }
      guard !reference.unsettled, !reference.retryableHistory else { throw ProofError.inUse }
      matchingIDs.insert(reference.id)
    }
    return matchingIDs.sorted()
  }

  /// A direct-outbox take owns every file named `<id>.<suffix>`; a reference to any one of them
  /// therefore claims the whole group, so the group is compared by its stem rather than by exact name.
  static let directSuffixes = ["partial.m4a", "m4a", "pcm", "wav", "body", "json"]

  static func directStem(_ key: String) -> String? {
    guard key.hasPrefix("direct/") else { return nil }
    let name = String(key.dropFirst("direct/".count))
    guard let suffix = directSuffixes.first(where: { name.hasSuffix("." + $0) }) else { return key }
    return "direct/" + String(name.dropLast(suffix.count + 1))
  }

  /// Passes only when every reference to any file of the direct take belongs to the same original take.
  /// A reference from the take's own direct record (`source == "direct"`) is the record this erasure
  /// removes, so it does not count as another holder.
  static func verifyDirectGroup(id: String, stem: String? = nil, references: [LegacyAudioReference],
                                live: Set<String> = []) throws {
    let expectedOwner = try owner(id)
    let stem = stem ?? "direct/" + id.lowercased()
    for reference in references {
      guard let key = try ownershipKey(reference.uri), directStem(key) == stem else { continue }
      guard try owner(reference.id) == expectedOwner else { throw ProofError.conflicting }
      guard !reference.unsettled, !live.contains(reference.id) else { throw ProofError.inUse }
      guard reference.source == "direct" || reference.source == "native" else { throw ProofError.inUse }
    }
  }
}
