import Foundation

private final class UnreadableDefaults: UserDefaults {
  override func synchronize() -> Bool { false }
}

@main
struct LegacyAudioInventoryTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let suite = "org.openwhispr.audio-inventory.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let id = "1700000000000-abc"
    let retry = "\(id)-retry-1700000001234"
    let uri = "file:///old/Library/Caches/transcript-audio/\(id).m4a"
    let cache = root.appendingPathComponent("Caches")
    let direct = root.appendingPathComponent("direct-dictations")
    func data(_ object: Any) throws -> Data { try JSONSerialization.data(withJSONObject: object) }
    let history = try data([["id": retry, "status": "failed", "audioUrl": uri],
                            ["id": "direct-job", "status": "failed", "audioUrl": "file:///app-group/direct-dictations/direct-job.m4a"]])
    try data([["jobId": id, "row": ["id": id, "audioUrl": uri]]]).write(to: root.appendingPathComponent("\(suite).keyboard_unsaved_takes"))
    try data([["version": 1, "jobId": id, "audioUri": uri, "discarded": false]]).write(to: root.appendingPathComponent("\(suite).keyboard_cloud_recovery"))
    defaults.set(URL(string: uri)!.path, forKey: "keyboard_upload_audio.\(retry)")
    defaults.set(String(data: try data(["version": 1, "jobIds": [retry]]), encoding: .utf8)!, forKey: "provider_pending_jobs")
    let result = try LegacyAudioInventory.read(history: history, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    precondition(Set(result.filter { $0.id == id }.map(\.source)) == Set(["handoff", "cloud"]), "Unsaved and Cloud references were not both inventoried")
    precondition(result.contains { $0.id == "direct-job" && $0.retryableHistory }, "A direct recording in History was missed")
    precondition(result.contains { $0.id == retry && $0.retryableHistory }, "The recovered Retry History reference was missed")
    precondition(result.contains { $0.id == retry && $0.unsettled && !$0.retryableHistory }, "The pending Retry provider reference was missed")
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: uri, references: result)
      preconditionFailure("The live Retry did not prevent erasure")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    defaults.removeObject(forKey: "provider_pending_jobs")
    let completedHistory = try data([["id": id, "status": "completed", "audioUrl": uri]])
    let orphanedProvider = try LegacyAudioInventory.read(history: completedHistory, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: uri, references: orphanedProvider)
      preconditionFailure("A provider reference missing from its index did not hold the recording")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    defaults.removeObject(forKey: "keyboard_upload_audio.\(retry)")
    let sourceURI = "file:///old/tmp/openwhispr_recording_1700000000000.m4a"
    defaults.set(sourceURI, forKey: "keyboard_upload_audio.\(retry)")
    let sourced = try LegacyAudioInventory.read(history: completedHistory, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: sourceURI, references: sourced)
      preconditionFailure("A provider Retry using the original source did not prevent erasure")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    defaults.removeObject(forKey: "keyboard_upload_audio.\(retry)")
    defaults.set(String(data: try data(["version": 1, "jobIds": [retry]]), encoding: .utf8)!, forKey: "provider_pending_jobs")
    let held = try LegacyAudioInventory.read(history: completedHistory, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: uri, references: held)
      preconditionFailure("A pending Retry without a readable audio key did not hold its original")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    defaults.removeObject(forKey: "provider_pending_jobs")
    let settled = try LegacyAudioInventory.read(history: completedHistory, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    let owned = try LegacyAudioOwnership.verify(owner: id, uri: uri, references: settled)
    precondition(owned == [id], "The shared references did not resolve to one owner")
    try FileManager.default.createDirectory(at: direct, withIntermediateDirectories: true)
    try data(["jobId": id, "status": "pending"]).write(to: direct.appendingPathComponent("\(id).json"))
    let pendingDirect = try LegacyAudioInventory.read(history: completedHistory, defaults: defaults, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: uri, references: pendingDirect)
      preconditionFailure("An active direct recording did not hold its owner")
    } catch LegacyAudioOwnership.ProofError.inUse {}
    do {
      _ = try LegacyAudioInventory.read(history: history, defaults: UnreadableDefaults(suiteName: suite)!, directory: root, appGroupID: suite, cacheDirectory: cache, directDirectory: direct)
      preconditionFailure("Unreadable defaults were accepted")
    } catch LegacyAudioInventory.InventoryError.unreadable {}
    print("Legacy inventory reads History, unsaved, Cloud and pending Retry references")
  }
}
