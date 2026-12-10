import Foundation
import Darwin

enum LegacyRecoveryInventory {
  enum InventoryError: Error { case unreadable }
  private static let prefixes = ["keyboard_upload_route.", "keyboard_upload_audio.", "keyboard_provider_result."]
  private static let identityKeys = ["keyboard_recording_job_id", "keyboard_pending_transcript_job_id", "keyboard_orphaned_raw_transcript_job_id"]
  private static let suffixes = ["partial.m4a", "json", "pcm", "body", "m4a", "wav"]

  static func read(defaults: UserDefaults, directDirectory: URL, files: FileManager = .default) throws -> [String] {
    guard defaults.synchronize() else { throw InventoryError.unreadable }
    var ids = Set<String>()
    func include(_ id: String) throws {
      guard !id.isEmpty, id.utf8.count <= 128 else { throw InventoryError.unreadable }
      ids.insert(id)
    }
    let snapshot = defaults.dictionaryRepresentation()
    for key in identityKeys {
      guard let value = snapshot[key] else { continue }
      guard let id = value as? String else { throw InventoryError.unreadable }
      if !id.isEmpty { try include(id) }
    }
    for key in snapshot.keys {
      for prefix in prefixes where key.hasPrefix(prefix) {
        try include(String(key.dropFirst(prefix.count)))
      }
    }
    if let raw = snapshot["provider_pending_jobs"] {
      guard let string = raw as? String, let data = string.data(using: .utf8),
            let index = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            index["version"] as? Int == 1, let jobs = index["jobIds"] as? [String] else {
        throw InventoryError.unreadable
      }
      for id in jobs { try include(id) }
    }
    var metadata = stat()
    if lstat(directDirectory.path, &metadata) != 0 {
      if errno == ENOENT { return ids.sorted() }
      throw InventoryError.unreadable
    }
    guard metadata.st_mode & S_IFMT == S_IFDIR else { throw InventoryError.unreadable }
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    for name in try files.contentsOfDirectory(atPath: directDirectory.path) {
      guard let suffix = suffixes.first(where: { name.hasSuffix("." + $0) }) else { continue }
      let id = String(name.dropLast(suffix.count + 1))
      guard id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { throw InventoryError.unreadable }
      try include(id)
    }
    return ids.sorted()
  }
}
