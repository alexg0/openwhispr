import Foundation
import Darwin

enum LegacyRecoveryInventory {
  enum InventoryError: Error { case unreadable }
  private static let prefixes = ["keyboard_upload_route.", "keyboard_upload_audio.", "keyboard_provider_result."]
  private static let identityKeys = ["keyboard_recording_job_id", "keyboard_pending_transcript_job_id", "keyboard_orphaned_raw_transcript_job_id"]
  private static let suffixes = ["partial.m4a", "json", "pcm", "body", "m4a", "wav"]

  static func read(defaults: UserDefaults, directDirectory: URL, handoffDirectory: URL? = nil,
                   appGroupID: String? = nil, files: FileManager = .default) throws -> [String] {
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
    if let fallback = snapshot["keyboard_unsaved_fallback"] {
      guard let raw = fallback as? String else { throw InventoryError.unreadable }
      if !raw.isEmpty {
        guard let data = raw.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
          throw InventoryError.unreadable
        }
        for row in rows {
          guard let id = row["jobId"] as? String else { throw InventoryError.unreadable }
          try include(id)
        }
      }
    }
    if let handoffDirectory, let appGroupID {
      for key in ["keyboard_cloud_recovery", "keyboard_pending_transcript_take", "keyboard_unsaved_takes"] {
        let url = handoffDirectory.appendingPathComponent("\(appGroupID).\(key)")
        let data: Data
        do { data = try Data(contentsOf: url) }
        catch {
          if (error as NSError).domain == NSCocoaErrorDomain && (error as NSError).code == NSFileReadNoSuchFileError { continue }
          throw InventoryError.unreadable
        }
        if data.isEmpty { continue }
        guard let json = try? JSONSerialization.jsonObject(with: data) else { throw InventoryError.unreadable }
        let rows: [[String: Any]]
        if let array = json as? [[String: Any]] { rows = array }
        else if let row = json as? [String: Any], key == "keyboard_pending_transcript_take" { rows = [row] }
        else { throw InventoryError.unreadable }
        for row in rows {
          guard let id = row["jobId"] as? String else { throw InventoryError.unreadable }
          try include(id)
        }
      }
    } else if handoffDirectory != nil || appGroupID != nil {
      throw InventoryError.unreadable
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
