import Foundation

@main
struct LegacyHistoryErasureTests {
  static func main() throws {
    let id = "1700000000000-abc"
    let retry = "\(id)-retry-1700000001234"
    let uri = "file:///old/Library/Caches/transcript-audio/\(id).m4a"
    let cache = URL(fileURLWithPath: "/new/Library/Caches", isDirectory: true)
    let direct = URL(fileURLWithPath: "/new/group/direct-dictations", isDirectory: true)
    func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value) }
    let inventory = try LegacyHistoryErasure.read(try json([
      ["id": id, "jobId": id, "status": "failed", "audioUrl": uri],
      ["id": retry, "jobId": retry, "status": "failed", "audioUrl": uri],
    ]), cacheDirectory: cache, directDirectory: direct)
    precondition(inventory.ids == [id, retry])
    precondition(inventory.audio.count == 1 && inventory.audio[0].id == id)
    precondition(inventory.audio[0].uri == "file:///new/Library/Caches/transcript-audio/\(id).m4a")
    do {
      _ = try LegacyHistoryErasure.read(try json([
        ["id": id, "audioUrl": uri],
        ["id": "1700000000001-other", "audioUrl": uri],
      ]), cacheDirectory: cache, directDirectory: direct)
      preconditionFailure("Different owners were assigned one recording")
    } catch LegacyHistoryErasure.InventoryError.conflicting {}
    do {
      _ = try LegacyHistoryErasure.read(try json([["id": id, "audioUrl": "https://example.com/audio.m4a"]]), cacheDirectory: cache, directDirectory: direct)
      preconditionFailure("An unowned recording path entered the erasure queue")
    } catch LegacyAudioOwnership.ProofError.unreadable {}
    let skipped = try LegacyHistoryErasure.read(try json([
      ["id": "1700000000002-empty", "audioUrl": ""],
      ["id": "1700000000003-none"],
      ["id": "1700000000004-tmp", "audioUrl": "file:///private/var/tmp/openwhispr_recording_x.m4a"],
    ]), cacheDirectory: cache, directDirectory: direct)
    precondition(skipped.audio.isEmpty && skipped.ids.count == 3, "A row with no managed recording blocked the inventory")
    print("Clear inventories cross-ID History recordings without inventing ownership")
  }
}
