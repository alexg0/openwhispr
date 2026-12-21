import Foundation

@main
struct LegacyRecoveryInventoryTests {
  static func main() throws {
    let suite = "openwhispr.legacy-inventory.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let direct = directory.appendingPathComponent("direct-dictations")
    defer {
      defaults.removePersistentDomain(forName: suite)
      try? FileManager.default.removeItem(at: directory)
    }
    try FileManager.default.createDirectory(at: direct, withIntermediateDirectories: true)
    defaults.set("handoff-42", forKey: "keyboard_recording_job_id")
    defaults.set("{\"version\":1,\"jobIds\":[\"provider-42\",\"provider-index-only\"]}", forKey: "provider_pending_jobs")
    defaults.set("file:///recording.m4a", forKey: "keyboard_upload_audio.provider-42")
    defaults.set("legacy-orphan", forKey: "keyboard_orphaned_raw_transcript_job_id")
    defaults.set("[{\"jobId\":\"fallback-result\",\"text\":\"Let's meet tomorrow.\"}]", forKey: "keyboard_unsaved_fallback")
    try Data("recording".utf8).write(to: direct.appendingPathComponent("direct-42.partial.m4a"))
    try Data("log".utf8).write(to: direct.appendingPathComponent("local-model.log"))
    let oldRecovery = directory.appendingPathComponent("\(suite).keyboard_cloud_recovery")
    try Data("[{\"version\":1,\"jobId\":\"old-upload\",\"audioUri\":\"file:///app/Library/Caches/transcript-audio/old-upload.m4a\",\"usageId\":\"old-upload\",\"route\":{\"mode\":\"openwhispr\"}}]".utf8).write(to: oldRecovery)
    try Data("{\"jobId\":\"old-result\",\"text\":\"The meeting starts at nine.\"}".utf8)
      .write(to: directory.appendingPathComponent("\(suite).keyboard_pending_transcript_take"))
    func inventory() throws -> [String] {
      try LegacyRecoveryInventory.read(defaults: defaults, directDirectory: direct, handoffDirectory: directory, appGroupID: suite)
    }
    let ids = try inventory()
    precondition(ids == ["direct-42", "fallback-result", "handoff-42", "legacy-orphan", "old-result", "old-upload", "provider-42", "provider-index-only"], "The legacy take inventory was incomplete")
    let authority = TakeAuthority(journal: TakeJournal(directory: directory))
    try authority.clear(verifiedActiveTake: { nil }, legacyIDs: { try inventory() })
    let reopened = TakeAuthority(journal: TakeJournal(directory: directory))
    let blocked = try reopened.blockedTakeIDs()
    precondition(blocked == ids, "Clear did not fence the real recovery inventory")
    defaults.set("file:///late.m4a", forKey: "keyboard_upload_audio.late-provider")
    try reopened.coverDiscoveredLegacy { try inventory() }
    let afterLateDiscovery = try TakeAuthority(journal: TakeJournal(directory: directory)).blockedTakeIDs()
    precondition(afterLateDiscovery.contains("late-provider"), "A late legacy recovery escaped Clear")
    defaults.set("{broken", forKey: "provider_pending_jobs")
    do {
      try reopened.clear(verifiedActiveTake: { nil }, legacyIDs: { try inventory() })
      preconditionFailure("An unreadable recovery index was accepted")
    } catch LegacyRecoveryInventory.InventoryError.unreadable {}
    defaults.removeObject(forKey: "provider_pending_jobs")
    try Data("not-json".utf8).write(to: oldRecovery)
    do {
      _ = try inventory()
      preconditionFailure("An unreadable legacy handoff file was accepted")
    } catch LegacyRecoveryInventory.InventoryError.unreadable {}
    try Data().write(to: oldRecovery)
    defaults.set("", forKey: "keyboard_unsaved_fallback")
    let afterEmpty = try inventory()
    precondition(!afterEmpty.contains("old-upload") && !afterEmpty.contains("fallback-result"), "An empty legacy value was not retired")
    try FileManager.default.removeItem(at: oldRecovery)
    try Data("recording".utf8).write(to: direct.appendingPathComponent("bad name.m4a"))
    do {
      _ = try LegacyRecoveryInventory.read(defaults: defaults, directDirectory: direct)
      preconditionFailure("An unidentifiable direct recording was accepted")
    } catch LegacyRecoveryInventory.InventoryError.unreadable {}
    print("Legacy recovery inventory reads pending take identities and refuses unreadable state")
  }
}
