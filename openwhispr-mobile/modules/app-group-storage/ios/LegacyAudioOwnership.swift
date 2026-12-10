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

  static func verify(owner id: String, uri: String, references: [LegacyAudioReference]) throws -> [String] {
    let expectedOwner = try owner(id)
    let name = try managedName(uri).lowercased()
    var matchingIDs = Set<String>()
    for reference in references {
      guard try managedName(reference.uri).lowercased() == name else { continue }
      guard try owner(reference.id) == expectedOwner else { throw ProofError.conflicting }
      guard !reference.unsettled, !reference.retryableHistory else { throw ProofError.inUse }
      matchingIDs.insert(reference.id)
    }
    return matchingIDs.sorted()
  }
}
