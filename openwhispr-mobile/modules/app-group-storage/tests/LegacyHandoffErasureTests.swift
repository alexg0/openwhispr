import Foundation

@main
struct LegacyHandoffErasureTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let suite = "org.openwhispr.legacy-erasure.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    try authority.clear(verifiedActiveTake: { nil }, legacyIDs: { ["1700000010000-old"] })
    _ = try authority.createTake(id: "1700000010001-new")
    let unsaved = root.appendingPathComponent("\(suite).keyboard_unsaved_takes")
    let pending = root.appendingPathComponent("\(suite).keyboard_pending_transcript_take")
    try Data(#"[{"jobId":"1700000010000-old","text":"Old finished text"},{"jobId":"1700000010001-new","text":"New finished text"}]"#.utf8).write(to: unsaved)
    try Data(#"{"jobId":"1700000010000-old","text":"Old pending text"}"#.utf8).write(to: pending)
    defaults.set(#"[{"jobId":"1700000010000-old","text":"Old fallback"},{"jobId":"1700000010001-new","text":"New fallback"}]"#, forKey: "keyboard_unsaved_fallback")
    defaults.set("1700000010001-new", forKey: "keyboard_orphaned_raw_transcript_job_id")
    defaults.set("New raw text", forKey: "keyboard_orphaned_raw_transcript")
    defaults.set("1700000010000-old", forKey: "keyboard_pending_transcript_job_id")
    defaults.set("Old pending text", forKey: "keyboard_pending_transcript")
    _ = defaults.synchronize()
    try LegacyHandoffErasure.erase(authority: authority, directory: root, appGroupID: suite, defaults: defaults) {
      ["1700000010000-old", "1700000010001-new"]
    }
    guard let kept = try JSONSerialization.jsonObject(with: Data(contentsOf: unsaved)) as? [[String: Any]] else {
      preconditionFailure("The remaining handoff list was unreadable")
    }
    precondition(kept.count == 1 && kept[0]["jobId"] as? String == "1700000010001-new", "A new take was erased or a cleared result survived")
    precondition(!FileManager.default.fileExists(atPath: pending.path), "The cleared pending delivery remained")
    let fallback = defaults.string(forKey: "keyboard_unsaved_fallback")!
    precondition(!fallback.contains("Old fallback") && fallback.contains("New fallback"), "Fallback erasure affected the wrong take")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == "New raw text", "A new orphan was erased")
    precondition(defaults.object(forKey: "keyboard_pending_transcript") == nil, "Cleared pending text remained")
    defaults.removeObject(forKey: "keyboard_orphaned_raw_transcript_job_id")
    _ = defaults.synchronize()
    do {
      try LegacyHandoffErasure.erase(authority: authority, directory: root, appGroupID: suite, defaults: defaults) { ["1700000010000-old"] }
      preconditionFailure("An unowned raw result was reported erased")
    } catch LegacyHandoffErasure.ErasureError.unowned {}
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == "New raw text", "An unowned result was deleted")
    defaults.removeObject(forKey: "keyboard_orphaned_raw_transcript")
    _ = defaults.synchronize()
    let outside = root.appendingPathComponent("outside.json")
    try Data(#"[{"jobId":"1700000010000-old","text":"Outside data"}]"#.utf8).write(to: outside)
    try FileManager.default.removeItem(at: unsaved)
    try FileManager.default.createSymbolicLink(at: unsaved, withDestinationURL: outside)
    do {
      try LegacyHandoffErasure.erase(authority: authority, directory: root, appGroupID: suite, defaults: defaults) { ["1700000010000-old"] }
      preconditionFailure("A linked handoff record was accepted")
    } catch {}
    let outsideData = try Data(contentsOf: outside)
    precondition(String(data: outsideData, encoding: .utf8)?.contains("Outside data") == true, "A linked record changed outside data")
    print("Legacy handoff erasure keeps new and unowned results while removing covered ones")
  }
}
