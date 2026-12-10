import Foundation
import CoreFoundation
import Darwin

struct LegacyAudioInventory {
  enum InventoryError: Error { case unreadable }

  static func read(history: Data, defaults: UserDefaults, directory: URL, appGroupID: String,
                   cacheDirectory: URL, directDirectory: URL) throws -> [LegacyAudioReference] {
    guard defaults.synchronize(), let historyRows = try JSONSerialization.jsonObject(with: history) as? [[String: Any]] else {
      throw InventoryError.unreadable
    }
    let values = defaults.dictionaryRepresentation()
    var references: [LegacyAudioReference] = []
    func append(id: String, value: Any?, unsettled: Bool = false, retryable: Bool = false, source: String) throws {
      guard let value, !(value is NSNull) else { return }
      guard let uri = value as? String else { throw InventoryError.unreadable }
      guard !uri.isEmpty else { return }
      let parsed = uri.hasPrefix("/") ? URL(fileURLWithPath: uri) : URL(string: uri)
      guard let url = parsed, url.isFileURL, url.query == nil, url.fragment == nil else { throw InventoryError.unreadable }
      guard url.deletingLastPathComponent().lastPathComponent == "transcript-audio" else { return }
      _ = try LegacyAudioOwnership.managedName(uri)
      _ = try LegacyAudioOwnership.owner(id)
      references.append(LegacyAudioReference(id: id, uri: uri, unsettled: unsettled, retryableHistory: retryable, source: source))
    }
    for row in historyRows {
      guard let id = row["id"] as? String, !id.isEmpty else { throw InventoryError.unreadable }
      if let status = row["status"], !(status is NSNull) {
        guard let value = status as? String, ["failed", "completed"].contains(value) else { throw InventoryError.unreadable }
      }
      try append(id: id, value: row["audioUrl"], retryable: row["status"] as? String == "failed", source: "history")
      if let job = row["jobId"], !(job is NSNull) {
        guard let jobID = job as? String, !jobID.isEmpty else { throw InventoryError.unreadable }
        if jobID != id { try append(id: jobID, value: row["audioUrl"], retryable: row["status"] as? String == "failed", source: "history") }
      }
    }
    var pending = Set<String>()
    if let raw = values["provider_pending_jobs"] {
      guard let string = raw as? String, let data = string.data(using: .utf8),
            let index = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let version = index["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
            version.doubleValue == 1, let ids = index["jobIds"] as? [String],
            ids.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 128 }) else { throw InventoryError.unreadable }
      pending = Set(ids)
    }
    for key in values.keys {
      for prefix in ["keyboard_upload_route.", "keyboard_upload_audio.", "keyboard_provider_result."] where key.hasPrefix(prefix) {
        let id = String(key.dropFirst(prefix.count))
        _ = try LegacyAudioOwnership.owner(id)
        pending.insert(id)
      }
    }
    if let active = values["keyboard_recording_job_id"] {
      guard let id = active as? String else { throw InventoryError.unreadable }
      if !id.isEmpty { pending.insert(id) }
    }
    for (key, value) in values where key.hasPrefix("keyboard_upload_audio.") {
      let id = String(key.dropFirst("keyboard_upload_audio.".count))
      try append(id: id, value: value, unsettled: pending.contains(id), source: "provider")
    }
    func appendHandoff(_ entry: [String: Any]) throws {
      guard let id = entry["jobId"] as? String, !id.isEmpty else { throw InventoryError.unreadable }
      if let value = entry["row"], !(value is NSNull) {
        guard let row = value as? [String: Any] else { throw InventoryError.unreadable }
        try append(id: id, value: row["audioUrl"], unsettled: pending.contains(id), source: "handoff")
        if let rowID = row["id"], !(rowID is NSNull) {
          guard let other = rowID as? String, !other.isEmpty else { throw InventoryError.unreadable }
          if other != id { try append(id: other, value: row["audioUrl"], unsettled: pending.contains(other), source: "handoff") }
        }
      }
      try append(id: id, value: entry["audioUrl"], unsettled: pending.contains(id), source: "handoff")
      try append(id: id, value: entry["audioUri"], unsettled: pending.contains(id), source: "handoff")
    }
    for key in ["keyboard_unsaved_takes", "keyboard_pending_transcript_take"] {
      let file = directory.appendingPathComponent("\(appGroupID).\(key)")
      guard let data = try LegacyCloudRecovery.contents(file: file), !data.isEmpty else { continue }
      let json = try JSONSerialization.jsonObject(with: data)
      if key == "keyboard_unsaved_takes" {
        guard let rows = json as? [[String: Any]] else { throw InventoryError.unreadable }
        for row in rows { try appendHandoff(row) }
      } else {
        guard let row = json as? [String: Any] else { throw InventoryError.unreadable }
        try appendHandoff(row)
      }
    }
    if let raw = values["keyboard_unsaved_fallback"] {
      guard let string = raw as? String else { throw InventoryError.unreadable }
      if !string.isEmpty {
        guard let data = string.data(using: .utf8), let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw InventoryError.unreadable }
        for row in rows { try appendHandoff(row) }
      }
    }
    let cloud = directory.appendingPathComponent("\(appGroupID).keyboard_cloud_recovery")
    for entry in try LegacyCloudRecovery.read(file: cloud, cacheDirectory: cacheDirectory) {
      try append(id: entry.jobID, value: entry.audioURL.absoluteString, unsettled: pending.contains(entry.jobID), source: "cloud")
    }
    var metadata = stat()
    if lstat(directDirectory.path, &metadata) == 0 {
      guard metadata.st_mode & S_IFMT == S_IFDIR else { throw InventoryError.unreadable }
      for name in try FileManager.default.contentsOfDirectory(atPath: directDirectory.path) where name.hasSuffix(".json") {
        let id = String(name.dropLast(5))
        guard !id.isEmpty, id.utf8.count <= 80,
              id.unicodeScalars.allSatisfy({ CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-").contains($0) }),
              let data = try LegacyCloudRecovery.contents(file: directDirectory.appendingPathComponent(name)), !data.isEmpty,
              let row = try JSONSerialization.jsonObject(with: data) as? [String: Any], row["jobId"] as? String == id,
              let status = row["status"] as? String, ["pending", "failed", "completed"].contains(status) else { throw InventoryError.unreadable }
        if status == "pending" { pending.insert(id) }
        try append(id: id, value: row["audioUrl"], unsettled: status == "pending", source: "direct")
        try append(id: id, value: row["audioUri"], unsettled: status == "pending", source: "direct")
      }
    } else if errno != ENOENT {
      throw InventoryError.unreadable
    }
    let pendingOwners = try Set(pending.map { try LegacyAudioOwnership.owner($0) })
    return try references.map { reference in
      let owner = try LegacyAudioOwnership.owner(reference.id)
      return LegacyAudioReference(id: reference.id, uri: reference.uri,
                                  unsettled: reference.unsettled || pendingOwners.contains(owner),
                                  retryableHistory: reference.retryableHistory, source: reference.source)
    }
  }
}
