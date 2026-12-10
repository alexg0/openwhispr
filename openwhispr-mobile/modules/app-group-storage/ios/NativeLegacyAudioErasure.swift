import Foundation
import Darwin
import CryptoKit

struct NativeLegacyAudioErasure {
  let authority: TakeAuthority
  let defaults: UserDefaults
  let directory: URL
  let appGroupID: String
  let cacheDirectory: URL
  let directDirectory: URL

  private func references(history: Data, native: [(id: String, uri: String)]) throws -> [LegacyAudioReference] {
    var refs = try LegacyAudioInventory.read(history: history, defaults: defaults, directory: directory,
                                             appGroupID: appGroupID, cacheDirectory: cacheDirectory,
                                             directDirectory: directDirectory)
    for entry in native {
      guard let url = URL(string: entry.uri), url.isFileURL else { throw LegacyAudioInventory.InventoryError.unreadable }
      guard url.deletingLastPathComponent().lastPathComponent == "transcript-audio" else { continue }
      _ = try LegacyAudioOwnership.managedName(entry.uri)
      refs.append(LegacyAudioReference(id: entry.id, uri: entry.uri, unsettled: false, retryableHistory: false, source: "native"))
    }
    return refs
  }

  static func revision(_ history: Data) -> String {
    SHA256.hash(data: history).map { String(format: "%02x", $0) }.joined()
  }

  private func withLegacyLock<T>(_ body: () throws -> T) throws -> T {
    let url = directory.appendingPathComponent("\(appGroupID).handoff.lock")
    let fd = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw TakeJournal.JournalError.lockUnavailable }
    defer { close(fd) }
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    while flock(fd, LOCK_EX | LOCK_NB) != 0 {
      guard errno == EWOULDBLOCK || errno == EINTR, ProcessInfo.processInfo.systemUptime < deadline else {
        throw TakeJournal.JournalError.lockUnavailable
      }
      usleep(10_000)
    }
    defer { flock(fd, LOCK_UN) }
    return try body()
  }

  private func verify(id: String, uri: String, source: String?, history: Data, native: [(id: String, uri: String)],
                      requireHistoryRemoved: Bool = false) throws -> [String] {
    let refs = try references(history: history, native: native)
    var ids = Set<String>()
    for candidate in [uri, source].compactMap({ $0 }) {
      ids.formUnion(try LegacyAudioOwnership.verify(owner: id, uri: candidate, references: refs))
      guard let name = try LegacyAudioOwnership.ownershipKey(candidate) else { throw TakeAuthority.AuthorityError.blocked }
      for reference in refs where try LegacyAudioOwnership.ownershipKey(reference.uri) == name {
        guard reference.source == "native" || (reference.source == "history" && !requireHistoryRemoved) else { throw TakeAuthority.AuthorityError.blocked }
      }
    }
    return ids.sorted()
  }

  @discardableResult
  func begin(id: String, version: String?, history: Data, revision: String,
             erase: (String, String?) throws -> Void) throws -> TakeAuthority.AudioErasureIntent {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    return try withLegacyLock {
      try authority.beginAudioErasure(takeID: id, winnerVersion: version, historyRevision: revision, proof: { uri, source, native in
        try verify(id: id, uri: uri, source: source, history: history, native: native, requireHistoryRemoved: true)
      }, erase: erase)
    }
  }

  func finish(id: String, history: Data, revision: String, retire: ([String], String) throws -> Void,
              verifyAbsent: (String, String?) throws -> Bool) throws {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    try withLegacyLock {
      try authority.finishAudioErasure(takeID: id, historyRevision: revision, proof: { uri, source, native in
        try verify(id: id, uri: uri, source: source, history: history, native: native, requireHistoryRemoved: true)
      }, retire: retire, verifyAbsent: verifyAbsent)
    }
  }
}
