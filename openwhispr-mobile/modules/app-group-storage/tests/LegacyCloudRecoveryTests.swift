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
