import Foundation
import CoreFoundation
import Darwin

enum LegacyDirectWinner {
  enum ImportError: Error { case unreadable, invalidRecord }

  static func read(directory: URL, id: String, userID: String) throws -> (context: Data, payload: Data, audioURI: String)? {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowed.contains($0) }),
          !userID.isEmpty else { throw ImportError.invalidRecord }
    var metadata = stat()
    if lstat(directory.path, &metadata) != 0 {
      if errno == ENOENT { return nil }
      throw ImportError.unreadable
    }
    guard metadata.st_mode & S_IFMT == S_IFDIR else { throw ImportError.unreadable }
    let url = directory.appendingPathComponent("\(id).json")
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW)
    if fd < 0 {
      if errno == ENOENT { return nil }
      throw ImportError.unreadable
    }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? handle.close() }
    guard fstat(fd, &metadata) == 0, metadata.st_mode & S_IFMT == S_IFREG,
          metadata.st_size > 0, metadata.st_size <= 1_000_000,
          let data = try handle.readToEnd(),
          let record = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw ImportError.unreadable
    }
    if let tracked = record["takeTracked"], !(tracked is NSNull) {
      guard let flag = tracked as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), !flag.boolValue else {
        throw ImportError.invalidRecord
      }
    }
    guard record["jobId"] as? String == id, record["userId"] as? String == userID,
          record["status"] as? String == "completed", let text = record["text"] as? String,
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          let created = integer(record["completedAtMs"]) ?? integer(record["startedAtMs"]),
          let tone = record["tone"] as? String,
          ["default", "formal", "casual", "very_casual", "excited", "raw"].contains(tone) else {
      throw ImportError.invalidRecord
    }
    if let rawEngine = record["engine"], !(rawEngine is NSNull), !(rawEngine is String) {
      throw ImportError.invalidRecord
    }
    let engine = record["engine"] as? String
    guard engine == nil || ["cloud", "parakeet-v2", "parakeet-v3"].contains(engine!) else {
      throw ImportError.invalidRecord
    }
    let local = engine != nil && engine != "cloud"
    let original = (record["originalText"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let context: [String: Any] = [
      "version": 1, "source": "keyboard", "route": ["provider": local ? "local" : "cloud"],
      "tone": tone, "translationTarget": record["translationTarget"] as? String ?? NSNull(),
      "language": NSNull(), "localModel": local ? engine! : NSNull(), "cleanupEnabled": false,
      "usageIdentity": ["userId": userID, "isAnonymous": false],
    ]
    var payload: [String: Any] = [
      "id": id, "jobId": id, "text": text, "originalText": original ?? "",
      "createdAt": created, "updatedAt": created, "provider": local ? "local" : "cloud",
      "requestContext": "keyboard", "keyboardTone": tone, "status": "completed", "takeTracked": true,
    ]
    if let duration = integer(record["durationMs"]) { payload["duration"] = Double(duration) / 1000 }
    if let translated = record["translatedTo"] as? String, !translated.isEmpty { payload["translatedTo"] = translated }
    if record["translationFailed"] as? Bool == true,
       let target = record["translationTarget"] as? String, !target.isEmpty {
      let label = (record["translationLabel"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? target
      payload["cleanupWarning"] = "Couldn't translate to \(label). The text was left untranslated."
    }
    if local { payload["localOnly"] = true }
    var run: [String: Any] = [:]
    if local { run["speechModel"] = engine! }
    for key in ["transcribeMs", "cleanupMs", "translateMs"] {
      if let value = integer(record[key]) { run[key] = value }
    }
    if !run.isEmpty { payload["run"] = run }
    return (try JSONSerialization.data(withJSONObject: context, options: [.sortedKeys]),
            try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
            directory.appendingPathComponent("\(id).m4a").absoluteString)
  }

  private static func integer(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.doubleValue.isFinite, number.doubleValue >= 0 else { return nil }
    return Int64(exactly: number.doubleValue)
  }
}
