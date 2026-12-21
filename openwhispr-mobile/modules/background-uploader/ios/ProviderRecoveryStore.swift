import Foundation

public enum ProviderRecoveryStore {
  private static let lock = NSLock()
  private static let indexKey = "provider_pending_jobs"
  private static let jobPrefixes = ["keyboard_upload_route.", "keyboard_upload_audio.", "keyboard_provider_result."]
  private struct PendingIndex: Codable {
    let version: Int
    let jobIds: [String]
  }

  // Scanning also migrates legacy per-job entries and repairs interrupted index writes.
  static func pendingJobIds(in storage: UserDefaults) throws -> [String] {
    guard storage.synchronize() else {
      throw NSError(domain: "ProviderRecovery", code: 6, userInfo: [NSLocalizedDescriptionKey: "The recovery inventory is unreadable."])
    }
    var ids = Set<String>()
    if let value = storage.object(forKey: indexKey) {
      guard let raw = value as? String, let data = raw.data(using: .utf8),
            let index = try? JSONDecoder().decode(PendingIndex.self, from: data), index.version == 1,
            index.jobIds.allSatisfy({ !$0.isEmpty && $0.count <= 128 }) else {
        throw NSError(domain: "ProviderRecovery", code: 6, userInfo: [NSLocalizedDescriptionKey: "The recovery inventory is unreadable."])
      }
      ids.formUnion(index.jobIds)
    }
    for key in storage.dictionaryRepresentation().keys {
      for prefix in jobPrefixes where key.hasPrefix(prefix) {
        let jobId = String(key.dropFirst(prefix.count))
        guard !jobId.isEmpty && jobId.count <= 128 else {
          throw NSError(domain: "ProviderRecovery", code: 6, userInfo: [NSLocalizedDescriptionKey: "The recovery inventory is unreadable."])
        }
        ids.insert(jobId)
      }
    }
    return ids.sorted()
  }

  private static func writeIndex(_ ids: [String], in storage: UserDefaults) {
    if let data = try? JSONEncoder().encode(PendingIndex(version: 1, jobIds: ids)),
       let raw = String(data: data, encoding: .utf8) { storage.set(raw, forKey: indexKey) }
  }

  public static func listPendingJobIds() throws -> [String] {
    lock.lock(); defer { lock.unlock() }
    let storage = try defaults()
    let ids = try pendingJobIds(in: storage)
    writeIndex(ids, in: storage)
    storage.synchronize()
    return ids
  }

  static func clear(jobId: String, in storage: UserDefaults) throws {
    let remaining = try pendingJobIds(in: storage).filter { $0 != jobId }
    for prefix in jobPrefixes { storage.removeObject(forKey: prefix + jobId) }
    writeIndex(remaining, in: storage)
    guard storage.synchronize(), jobPrefixes.allSatisfy({ storage.object(forKey: $0 + jobId) == nil }),
          let raw = storage.string(forKey: indexKey), let data = raw.data(using: .utf8),
          let index = try? JSONDecoder().decode(PendingIndex.self, from: data),
          index.version == 1, index.jobIds == remaining else {
      throw NSError(domain: "ProviderRecovery", code: 7, userInfo: [NSLocalizedDescriptionKey: "The recovery data could not be erased."])
    }
  }

  public static func clear(jobId: String) throws {
    lock.lock(); defer { lock.unlock() }
    try clear(jobId: jobId, in: defaults())
  }

  private static func validated(_ snapshotJSON: String) throws -> ProviderJobMetadata {
    guard let metadata = ProviderJobMetadata.decode(snapshotJSON), metadata.route.provider == "byok",
          ["dictation", "upload"].contains(metadata.route.inferenceRoute?.scope ?? "") else {
      throw NSError(domain: "ProviderRecovery", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid provider recovery route."])
    }
    return metadata
  }

  private static func defaults() throws -> UserDefaults {
    let bundleId = Bundle.main.bundleIdentifier ?? "com.gizmolabs.openwhispr"
    guard let defaults = UserDefaults(suiteName: "group.\(bundleId)") else {
      throw NSError(domain: "ProviderRecovery", code: 2, userInfo: [NSLocalizedDescriptionKey: "Provider recovery storage is unavailable."])
    }
    return defaults
  }

  public static func savePending(snapshotJSON: String, audioUri: String) throws {
    lock.lock(); defer { lock.unlock() }
    try savePending(snapshotJSON: snapshotJSON, audioUri: audioUri, in: defaults())
  }

  static func savePending(snapshotJSON: String, audioUri: String, in storage: UserDefaults) throws {
    _ = try pendingJobIds(in: storage)
    let metadata = try validated(snapshotJSON)
    guard let audioURL = audioUri.hasPrefix("file://") ? URL(string: audioUri) : (audioUri.hasPrefix("/") ? URL(fileURLWithPath: audioUri) : nil),
          audioURL.isFileURL, FileManager.default.fileExists(atPath: audioURL.path) else {
      throw NSError(domain: "ProviderRecovery", code: 3, userInfo: [NSLocalizedDescriptionKey: "The original recording is unavailable."])
    }
    let routeKey = "keyboard_upload_route.\(metadata.jobId)"
    let audioKey = "keyboard_upload_audio.\(metadata.jobId)"
    guard let encodedRoute = metadata.encoded else {
      throw NSError(domain: "ProviderRecovery", code: 5, userInfo: [NSLocalizedDescriptionKey: "The original recording could not be preserved."])
    }
    storage.set(encodedRoute, forKey: routeKey)
    storage.set(audioUri, forKey: audioKey)
    writeIndex(try pendingJobIds(in: storage), in: storage)
    let synchronized = storage.synchronize()
    let routeMatches = storage.string(forKey: routeKey) == encodedRoute
    let audioMatches = storage.string(forKey: audioKey) == audioUri
    guard synchronized, routeMatches,
          audioMatches,
          let rawIndex = storage.string(forKey: indexKey), let indexData = rawIndex.data(using: .utf8),
          let index = try? JSONDecoder().decode(PendingIndex.self, from: indexData),
          index.version == 1, index.jobIds.contains(metadata.jobId) else {
      throw NSError(domain: "ProviderRecovery", code: 5, userInfo: [NSLocalizedDescriptionKey: "The original recording could not be preserved."])
    }
  }

  public static func saveResult(snapshotJSON: String, text: String) throws {
    let metadata = try validated(snapshotJSON)
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let result = metadata.resultEnvelope(text: trimmed) else {
      throw NSError(domain: "ProviderRecovery", code: 4, userInfo: [NSLocalizedDescriptionKey: "Provider transcript is unavailable."])
    }
    lock.lock(); defer { lock.unlock() }
    let storage = try defaults()
    _ = try pendingJobIds(in: storage)
    storage.set(result, forKey: "keyboard_provider_result.\(metadata.jobId)")
    writeIndex(try pendingJobIds(in: storage), in: storage)
    storage.synchronize()
  }
}
