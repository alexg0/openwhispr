import Foundation

struct LegacyHistoryErasure {
  enum InventoryError: Error { case unreadable, conflicting }

  struct Inventory {
    let ids: [String]
    let audio: [(id: String, uri: String)]
  }

  static func read(_ history: Data, cacheDirectory: URL, directDirectory: URL) throws -> Inventory {
    guard let rows = try JSONSerialization.jsonObject(with: history) as? [[String: Any]] else { throw InventoryError.unreadable }
    var ids = Set<String>()
    var audio = [String: (key: String, uri: String)]()
    var owners = [String: String]()
    for row in rows {
      guard let id = row["id"] as? String, !id.isEmpty else { throw InventoryError.unreadable }
      let job: String
      if let value = row["jobId"], !(value is NSNull) {
        guard let parsed = value as? String, !parsed.isEmpty else { throw InventoryError.unreadable }
        job = parsed
      } else { job = id }
      let owner = try LegacyAudioOwnership.owner(job)
      let tracked = (row["takeTracked"] as? Bool) == true
      let audioOwner = tracked ? id : owner
      ids.formUnion([id, job, owner, audioOwner])
      guard !tracked, let value = row["audioUrl"], !(value is NSNull) else { continue }
      guard let raw = value as? String, !raw.isEmpty, let key = try LegacyAudioOwnership.ownershipKey(raw) else { throw InventoryError.unreadable }
      let parsed = raw.hasPrefix("/") ? URL(fileURLWithPath: raw) : URL(string: raw)!
      let destination: URL
      if key.hasPrefix("history/") {
        destination = cacheDirectory.appendingPathComponent("transcript-audio", isDirectory: true).appendingPathComponent(parsed.lastPathComponent)
      } else if key.hasPrefix("direct/") {
        destination = directDirectory.appendingPathComponent(parsed.lastPathComponent)
      } else {
        throw InventoryError.unreadable
      }
      if let previous = audio[audioOwner], previous.key != key { throw InventoryError.conflicting }
      if let previousOwner = owners[key], previousOwner != audioOwner { throw InventoryError.conflicting }
      owners[key] = audioOwner
      audio[audioOwner] = (key, destination.absoluteString)
    }
    return Inventory(ids: ids.sorted(), audio: audio.map { (id: $0.key, uri: $0.value.uri) }.sorted { $0.id < $1.id })
  }
}
