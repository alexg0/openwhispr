import Foundation

enum LegacyHandoffErasure {
  enum ErasureError: Error { case unreadable, unowned, refused }

  static func erase(authority: TakeAuthority, directory: URL, appGroupID: String,
                    defaults: UserDefaults, inventory: () throws -> [String]) throws {
    try authority.withCoveredLegacy(read: inventory) { covered in
      let ids = Set(covered)
      for key in ["keyboard_unsaved_takes", "keyboard_pending_transcript_take"] {
        let file = directory.appendingPathComponent("\(appGroupID).\(key)")
        guard let data = try LegacyCloudRecovery.contents(file: file), !data.isEmpty else { continue }
        let json = try JSONSerialization.jsonObject(with: data)
        if key == "keyboard_unsaved_takes" {
          guard let rows = json as? [[String: Any]], rows.allSatisfy({ $0["jobId"] is String }) else { throw ErasureError.unreadable }
          let kept = rows.filter { row in
            guard let id = row["jobId"] as? String else { return true }
            return !ids.contains(id)
          }
          if kept.count != rows.count { try replace(file: file, json: kept) }
        } else {
          guard let row = json as? [String: Any], let id = row["jobId"] as? String, !id.isEmpty else { throw ErasureError.unreadable }
          if ids.contains(id) { try remove(file: file) }
        }
      }
      guard defaults.synchronize() else { throw ErasureError.unreadable }
      if let value = defaults.object(forKey: "keyboard_unsaved_fallback") {
        guard let raw = value as? String else { throw ErasureError.unreadable }
        if !raw.isEmpty {
          guard let data = raw.data(using: .utf8),
                let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]],
                rows.allSatisfy({ $0["jobId"] is String }) else { throw ErasureError.unreadable }
          let kept = rows.filter { row in
            guard let id = row["jobId"] as? String else { return true }
            return !ids.contains(id)
          }
          if kept.count != rows.count {
            let data = try JSONSerialization.data(withJSONObject: kept, options: [.sortedKeys])
            guard let replacement = String(data: data, encoding: .utf8) else { throw ErasureError.unreadable }
            defaults.set(replacement, forKey: "keyboard_unsaved_fallback")
            guard defaults.synchronize(), defaults.string(forKey: "keyboard_unsaved_fallback") == replacement else { throw ErasureError.refused }
          }
        }
      }
      try eraseSlot(defaults: defaults, ids: ids, idKey: "keyboard_orphaned_raw_transcript_job_id",
                    valueKeys: ["keyboard_orphaned_raw_transcript", "keyboard_orphaned_transcript_cleaned_job_id"])
      try eraseSlot(defaults: defaults, ids: ids, idKey: "keyboard_pending_transcript_job_id",
                    valueKeys: ["keyboard_pending_transcript"])
    }
  }

  private static func eraseSlot(defaults: UserDefaults, ids: Set<String>, idKey: String, valueKeys: [String]) throws {
    let owner = defaults.object(forKey: idKey)
    guard owner == nil || owner is String else { throw ErasureError.unreadable }
    let id = owner as? String
    guard let id, !id.isEmpty else {
      if valueKeys.contains(where: { defaults.object(forKey: $0) != nil }) { throw ErasureError.unowned }
      return
    }
    guard ids.contains(id) else { return }
    for key in valueKeys + [idKey] { defaults.removeObject(forKey: key) }
    guard defaults.synchronize(), (valueKeys + [idKey]).allSatisfy({ defaults.object(forKey: $0) == nil }) else { throw ErasureError.refused }
  }

  private static func replace(file: URL, json: Any) throws {
    let replacement = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
    try replacement.write(to: file, options: .atomic)
    guard try LegacyCloudRecovery.contents(file: file) == replacement else { throw ErasureError.refused }
  }

  private static func remove(file: URL) throws {
    try FileManager.default.removeItem(at: file)
    guard try LegacyCloudRecovery.contents(file: file) == nil else { throw ErasureError.refused }
  }
}
