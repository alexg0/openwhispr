import Foundation
import CoreFoundation

enum LegacyHandoffWinner {
  enum ImportError: Error { case unreadable, conflicting }

  static func read(id: String, unsavedFile: URL, fallback: String?) throws -> (context: Data, payload: Data)? {
    guard !id.isEmpty, id.utf8.count <= 128 else { throw ImportError.unreadable }
    var entries: [[String: Any]] = []
    if let data = try LegacyCloudRecovery.contents(file: unsavedFile), !data.isEmpty {
      guard let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw ImportError.unreadable }
      entries += rows
    }
    if let fallback, !fallback.isEmpty {
      guard let data = fallback.data(using: .utf8),
            let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw ImportError.unreadable }
      entries += rows
    }
    guard entries.allSatisfy({ ($0["jobId"] as? String)?.isEmpty == false }) else { throw ImportError.unreadable }
    let matches = entries.filter { $0["jobId"] as? String == id }
    guard !matches.isEmpty else { return nil }
    var candidates: [(context: Data, payload: Data)] = []
    for entry in matches {
      guard let row = entry["row"] as? [String: Any], let provider = row["provider"] as? String,
            ["cloud", "local", "byok"].contains(provider), let text = row["text"] as? String,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
      if let rowID = row["id"] as? String, rowID != id { throw ImportError.conflicting }
      if let audio = row["audioUrl"] as? String, !audio.isEmpty { continue }
      let timestamp = number(row["createdAt"]) ?? id.split(separator: "-").first.flatMap { Int64($0) }
      guard let timestamp, timestamp > 0 else { continue }
      let rowOriginal = row["originalText"] as? String
      let recordedOriginal = entry["originalText"] as? String
      if let rowOriginal, let recordedOriginal, rowOriginal != recordedOriginal { throw ImportError.conflicting }
      let original = rowOriginal ?? recordedOriginal ?? ""
      let context: [String: Any] = ["legacyUnattributed": true]
      var payload: [String: Any] = ["id": id, "jobId": id, "text": text, "originalText": original,
        "provider": provider, "createdAt": timestamp, "updatedAt": timestamp,
        "requestContext": "keyboard", "status": "completed", "takeTracked": true]
      for key in ["run", "duration", "cleanupWarning", "translatedTo", "keyboardTone", "translationTarget", "inferenceRoute", "cleanupRoute", "cleanupUnavailable", "localOnly"] {
        if let value = row[key], !(value is NSNull) { payload[key] = value }
      }
      candidates.append((try JSONSerialization.data(withJSONObject: context, options: [.sortedKeys]),
                         try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])))
    }
    guard let first = candidates.first else { return nil }
    guard candidates.allSatisfy({ $0.context == first.context && $0.payload == first.payload }),
          candidates.count == matches.count else { throw ImportError.conflicting }
    return first
  }

  static func retire(id: String, expected: Data, unsavedFile: URL, defaults: UserDefaults) throws {
    guard defaults.synchronize() else { throw ImportError.unreadable }
    let value = defaults.object(forKey: "keyboard_unsaved_fallback")
    guard value == nil || value is String else { throw ImportError.unreadable }
    let fallback = value as? String
    let current = try read(id: id, unsavedFile: unsavedFile, fallback: fallback)
    if let current, current.payload != expected { throw ImportError.conflicting }
    if let data = try LegacyCloudRecovery.contents(file: unsavedFile), !data.isEmpty {
      guard let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]],
            rows.allSatisfy({ $0["jobId"] is String }) else { throw ImportError.unreadable }
      let kept = rows.filter { $0["jobId"] as? String != id }
      if kept.count != rows.count {
        guard current != nil else { throw ImportError.conflicting }
        let replacement = try JSONSerialization.data(withJSONObject: kept, options: [.sortedKeys])
        try replacement.write(to: unsavedFile, options: .atomic)
        guard try LegacyCloudRecovery.contents(file: unsavedFile) == replacement else { throw ImportError.unreadable }
      }
    }
    if let fallback, !fallback.isEmpty {
      guard let bytes = fallback.data(using: .utf8),
            let rows = try JSONSerialization.jsonObject(with: bytes) as? [[String: Any]],
            rows.allSatisfy({ $0["jobId"] is String }) else { throw ImportError.unreadable }
      let kept = rows.filter { $0["jobId"] as? String != id }
      if kept.count != rows.count {
        guard current != nil else { throw ImportError.conflicting }
        let data = try JSONSerialization.data(withJSONObject: kept, options: [.sortedKeys])
        guard let replacement = String(data: data, encoding: .utf8) else { throw ImportError.unreadable }
        defaults.set(replacement, forKey: "keyboard_unsaved_fallback")
        guard defaults.synchronize(), defaults.string(forKey: "keyboard_unsaved_fallback") == replacement else { throw ImportError.unreadable }
      }
    }
  }

  private static func number(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.doubleValue.isFinite, number.doubleValue > 0 else { return nil }
    return Int64(exactly: number.doubleValue)
  }
}
