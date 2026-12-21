import Foundation

@main
struct LegacyCloudRecoveryTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let file = root.appendingPathComponent("keyboard_cloud_recovery")
    let cache = root.appendingPathComponent("Caches", isDirectory: true)
    func put(_ text: String) throws { try Data(text.utf8).write(to: file) }
    let absent = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(absent.isEmpty, "A missing legacy Cloud inventory was not empty")
    try put(#"[{"version":1,"jobId":"1700000010000-recording","usageId":"recording-4A32","audioUri":"file:///var/mobile/Containers/Data/Application/OLD/Library/Caches/transcript-audio/1700000010000.m4a","requestContext":"recording","route":{"provider":"cloud"},"language":"en"}]"#)
    let entries = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(entries.count == 1 && entries[0].jobID == "1700000010000-recording", "The legacy job was lost")
    precondition(entries[0].usageID == "recording-4A32", "The original billing identity was lost")
    precondition(entries[0].audioURL == cache.appendingPathComponent("transcript-audio/1700000010000.m4a"), "The old container path was not rebased")
    try FileManager.default.createDirectory(at: root.appendingPathComponent("journal"), withIntermediateDirectories: true)
    let authority = TakeAuthority(journal: TakeJournal(directory: root.appendingPathComponent("journal")))
    try authority.clear(verifiedActiveTakeID: nil)
    let audioRoot = cache.appendingPathComponent("transcript-audio", isDirectory: true)
    try FileManager.default.createDirectory(at: audioRoot, withIntermediateDirectories: true)
    let recording = audioRoot.appendingPathComponent("1700000010000.m4a")
    try Data("voice recording".utf8).write(to: recording)
    try LegacyCloudRecovery.stageCovered(authority: authority, file: file, cacheDirectory: cache) { ["1700000010000-recording"] }
    let restored = TakeAuthority(journal: TakeJournal(directory: root.appendingPathComponent("journal")))
    let retained = try restored.erasureAudio(takeID: "1700000010000-recording")
    precondition(retained == recording.absoluteString, "Clear did not retain the legacy recording for erasure")
    let denied = NativeRetainedAudio(authority: restored, cacheDirectory: cache, remove: { _ in throw CocoaError(.fileWriteNoPermission) })
    let deniedIDs = try VerifiedRelease.erasePending(denied, restored)
    precondition(deniedIDs == ["1700000010000-recording"] && FileManager.default.fileExists(atPath: recording.path), "A refused legacy recording deletion did not remain pending")
    do {
      try LegacyCloudRecovery.retireCovered(authority: restored, file: file, cacheDirectory: cache)
      preconditionFailure("Legacy metadata was retired while its recording remained")
    } catch {}
    let afterRefusal = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(afterRefusal.count == 1, "A refused erasure lost its legacy recovery record")
    let retried = NativeRetainedAudio(authority: restored, cacheDirectory: cache)
    let retryIDs = try VerifiedRelease.erasePending(retried, restored)
    precondition(retryIDs.isEmpty && !FileManager.default.fileExists(atPath: recording.path), "Legacy recording erasure did not retry")
    _ = try restored.createTake(id: "1700000010001-new")
    try put(#"[{"version":1,"jobId":"1700000010000-recording","usageId":"recording-4A32","audioUri":"file:///old/Caches/transcript-audio/1700000010000.m4a"},{"version":1,"jobId":"1700000010001-new","usageId":"recording-4A33","audioUri":"file:///old/Caches/transcript-audio/new.m4a"}]"#)
    try LegacyCloudRecovery.retireCovered(authority: restored, file: file, cacheDirectory: cache, keeping: { $0 == "1700000010000-recording" })
    let keptRecords = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(keptRecords.count == 2, "A record whose audio deletion was refused was retired")
    try LegacyCloudRecovery.retireCovered(authority: restored, file: file, cacheDirectory: cache)
    let remaining = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(remaining.map(\.jobID) == ["1700000010001-new"], "Legacy erasure failed to retire the cleared record or kept a new take")
    try put(#"[{"version":1,"jobId":"1700000010000-recording","audioUri":"file:///old/Caches/transcript-audio/1700000010000.m4a"}]"#)
    let missingUsage = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
    precondition(missingUsage[0].usageID == nil, "An unknown legacy billing identity was invented")
    for invalid in ["", "{broken", #"[{"version":1,"jobId":"1700000010000-recording","audioUri":"file:///old/Caches/transcript-audio/../private.m4a"}]"#, #"[{"version":1,"jobId":"1700000010000-recording","audioUri":"file:///old/Caches/transcript-audio/a.m4a"},{"version":1,"jobId":"1700000010000-recording","audioUri":"file:///old/Caches/transcript-audio/b.m4a"}]"#, #"[{"version":1,"jobId":"1700000010000-recording","audioUri":"file:///old/Caches/transcript-audio/a.m4a"},{"version":1,"jobId":"1700000010001-recording","audioUri":"file:///old/Caches/transcript-audio/a.m4a"}]"#, #"[{"version":1,"jobId":"1700000010000-recording","usageId":"","audioUri":"file:///old/Caches/transcript-audio/a.m4a"}]"#] {
      try put(invalid)
      do {
        _ = try LegacyCloudRecovery.read(file: file, cacheDirectory: cache)
        preconditionFailure("Unreadable or ambiguous legacy recovery was accepted")
      } catch {}
    }
    print("Legacy Cloud recovery preserves the original usage ID and rebases only owned audio")
  }
}
