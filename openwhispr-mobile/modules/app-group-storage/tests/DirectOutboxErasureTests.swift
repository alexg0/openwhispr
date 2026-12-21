import Foundation

@main
struct DirectOutboxErasureTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let directory = root.appendingPathComponent("direct-dictations")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    _ = try authority.createTake(id: "cancelled", directOutbox: true)
    _ = try authority.createTake(id: "old")
    for name in ["cancelled.json", "cancelled.pcm", "old.json", "unmigrated.json"] {
      try Data("recording".utf8).write(to: directory.appendingPathComponent(name))
    }
    try authority.cancel(takeID: "cancelled")
    try DirectOutboxErasure(directory: directory, authority: authority).eraseCovered()
    let pending = try authority.pendingErasures()
    precondition(pending.contains("cancelled"), "Cancel lost its durable erasure obligation")
    let beforeClear = Set(try FileManager.default.contentsOfDirectory(atPath: directory.path))
    precondition(beforeClear == ["old.json", "unmigrated.json"], "Cancel did not erase exactly its own outbox")
    _ = try authority.createTake(id: "active")
    try authority.clear(verifiedActiveTakeID: "active")
    _ = try authority.createTake(id: "new")
    for name in ["old.json", "old.pcm", "active.json", "active.pcm", "new.json", "new.m4a", "legacy.json", "legacy.m4a", "local-model.log"] {
      try Data("recording".utf8).write(to: directory.appendingPathComponent(name))
    }
    let refusing = DirectOutboxErasure(directory: directory, authority: authority, remove: { url in
      if url.lastPathComponent == "old.pcm" { throw CocoaError(.fileWriteNoPermission) }
      try FileManager.default.removeItem(at: url)
    })
    do {
      try refusing.eraseCovered()
      preconditionFailure("A refused direct-audio deletion was accepted")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    let afterRefusal = Set(try FileManager.default.contentsOfDirectory(atPath: directory.path))
    precondition(afterRefusal.contains("old.pcm") && afterRefusal.contains("old.json"), "A refused audio deletion lost its manifest")
    precondition(!afterRefusal.contains("legacy.json") && !afterRefusal.contains("legacy.m4a") && !afterRefusal.contains("unmigrated.json"), "A covered legacy record survived")
    precondition(afterRefusal.contains("active.pcm") && afterRefusal.contains("new.m4a"), "Erasure touched a live or new capture")
    let unconfirmed = DirectOutboxErasure(directory: directory, authority: authority, remove: { url in
      if url.lastPathComponent != "old.pcm" { try FileManager.default.removeItem(at: url) }
    })
    do {
      try unconfirmed.eraseCovered()
      preconditionFailure("An unconfirmed direct-audio deletion was accepted")
    } catch DirectOutboxErasure.ErasureError.incomplete {}
    precondition(FileManager.default.fileExists(atPath: directory.appendingPathComponent("old.json").path),
                 "An unconfirmed audio deletion lost its manifest")
    let eraser = DirectOutboxErasure(directory: directory, authority: authority)
    try eraser.eraseCovered()
    let afterRetry = Set(try FileManager.default.contentsOfDirectory(atPath: directory.path))
    precondition(afterRetry == ["active.json", "active.pcm", "new.json", "new.m4a", "local-model.log"], "Erasure did not retry exactly the covered files")
    try Data().write(to: directory.appendingPathComponent("invalid name.json"))
    do {
      try eraser.eraseCovered()
      preconditionFailure("An unreadable outbox identity was accepted")
    } catch DirectOutboxErasure.ErasureError.unreadable {}
    print("PASS: direct outbox erasure preserves active and new takes and retries refused deletes")
  }
}
