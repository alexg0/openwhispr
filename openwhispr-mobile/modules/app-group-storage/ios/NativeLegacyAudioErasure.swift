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
      guard try LegacyAudioOwnership.ownershipKey(entry.uri) != nil else { continue }
      refs.append(LegacyAudioReference(id: entry.id, uri: entry.uri, unsettled: false, retryableHistory: false, source: "native"))
    }
    return refs
  }

  static func revision(_ history: Data) -> String {
    SHA256.hash(data: history).map { String(format: "%02x", $0) }.joined()
  }

  func withLegacyLock<T>(_ body: () throws -> T) throws -> T {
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
                      live: Set<String>, requireHistoryRemoved: Bool = false, retiringLegacy: Bool = false) throws -> [String] {
    let refs = try references(history: history, native: native)
    var ids = Set<String>()
    for candidate in [uri, source].compactMap({ $0 }) {
      ids.formUnion(try LegacyAudioOwnership.verify(owner: id, uri: candidate, references: refs))
      guard let name = try LegacyAudioOwnership.ownershipKey(candidate) else { throw TakeAuthority.AuthorityError.blocked }
      // Removing a direct take's audio removes every companion file of its group, so each holder of any of them counts.
      if let stem = LegacyAudioOwnership.directStem(name) {
        try LegacyAudioOwnership.verifyDirectGroup(id: id, stem: stem, references: refs, live: live)
      }
      for reference in refs where try LegacyAudioOwnership.ownershipKey(reference.uri) == name {
        // A covered take's own recovery records are retired right after its audio is verified
        // absent, so they do not hold the audio; History and every other owner's records do.
        let retiring = retiringLegacy && ["cloud", "handoff"].contains(reference.source)
        guard reference.source == "native" || retiring || (reference.source == "history" && !requireHistoryRemoved) else { throw TakeAuthority.AuthorityError.blocked }
      }
    }
    return ids.sorted()
  }

  @discardableResult
  func begin(id: String, version: String?, history: Data, revision: String,
             erase: (String, String?) throws -> Void) throws -> TakeAuthority.AudioErasureIntent {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    return try withLegacyLock {
      return try authority.beginAudioErasure(takeID: id, winnerVersion: version, historyRevision: revision, proof: { uri, source, native, live in
        try verify(id: id, uri: uri, source: source, history: history, native: native, live: live, requireHistoryRemoved: true)
      }, erase: erase)
    }
  }

  func finish(id: String, history: Data, revision: String, retire: ([String], String) throws -> Void,
              verifyAbsent: (String, String?) throws -> Bool) throws {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    try withLegacyLock {
      try authority.finishAudioErasure(takeID: id, historyRevision: revision, proof: { uri, source, native, live in
        try verify(id: id, uri: uri, source: source, history: history, native: native, live: live, requireHistoryRemoved: true)
      }, retire: retire, verifyAbsent: verifyAbsent)
    }
  }

  /// Direct-outbox deletion under the same legacy lock and History snapshot as retained-audio
  /// erasure: a take's files go only when every reference to any file of its group is its own.
  func eraseDirect(history: Data, revision: String, outbox: DirectOutboxErasure) throws {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    try withLegacyLock {
      try outbox.eraseCovered(proof: { id, _, native, live in
        let refs = try references(history: history, native: native)
        try LegacyAudioOwnership.verifyDirectGroup(id: id, references: refs, live: live)
      })
    }
  }

  /// One drained job's files, under the same legacy lock and History snapshot: they go only when
  /// every reference to any file of the job's group is the job's own, so a legacy History row that
  /// still names its recording keeps it.
  func eraseDirectJob(id: String, history: Data, revision: String, outbox: DirectOutboxErasure) throws {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    try withLegacyLock {
      try authority.withAudioReferences { native, live in
        try outbox.eraseJob(id: id, proof: {
          let refs = try references(history: history, native: native)
          try LegacyAudioOwnership.verifyDirectGroup(id: id, references: refs, live: live)
        })
      }
    }
  }

  /// Handoff records that name audio, one URI per take, so covered handoff audio is staged
  /// for the same proved erasure as cloud-recovery audio instead of being retired unseen.
  func handoffAudio(history: Data) throws -> [(id: String, uri: String)] {
    let held = Set(try authority.nativeAudioReferences().map(\.id))
    var found: [String: String?] = [:]
    for reference in try references(history: history, native: []) where reference.source == "handoff" && !held.contains(reference.id) {
      // Only the app's own recording folder is stageable, rebased as cloud recovery paths are.
      guard try LegacyAudioOwnership.ownershipKey(reference.uri)?.hasPrefix("history/") == true else { continue }
      let name = (reference.uri as NSString).lastPathComponent
      let uri = cacheDirectory.appendingPathComponent("transcript-audio", isDirectory: true).appendingPathComponent(name).absoluteString
      if let existing = found[reference.id], existing != uri { found[reference.id] = .some(nil) }
      else if found[reference.id] == nil { found[reference.id] = uri }
    }
    return found.compactMap { id, uri in uri.map { (id: id, uri: $0) } }.sorted { $0.id < $1.id }
  }

  /// Whether a recovery record's recording may still be on disk: its recorded path, and the folder
  /// it now lives in after a container move, which is where handoff and recovery audio are read.
  private func audioMayRemain(_ uri: String) throws -> Bool {
    guard let url = uri.hasPrefix("/") ? URL(fileURLWithPath: uri) : URL(string: uri), url.isFileURL else { return true }
    var paths = [url.path]
    let name = url.lastPathComponent
    switch try LegacyAudioOwnership.ownershipKey(uri) {
    case let key? where key.hasPrefix("history/"):
      paths.append(cacheDirectory.appendingPathComponent("transcript-audio", isDirectory: true).appendingPathComponent(name).path)
    case let key? where key.hasPrefix("direct/"):
      paths.append(directDirectory.appendingPathComponent(name).path)
    default: break
    }
    return paths.contains { path in
      var metadata = stat()
      return !(lstat(path, &metadata) != 0 && errno == ENOENT)
    }
  }

  /// Erases the audio of every covered take only after the fence-bound ownership proof passes for
  /// the exact History snapshot, then confirms it absent and settles the obligation. `retire` runs
  /// under the same lock for the takes whose records may now go; a take whose audio was refused, or
  /// is still on disk under any record of its owner, keeps every record. Returns the refused takes.
  func erasePending(history: Data, revision: String, audio: NativeRetainedAudio,
                    retire: (Set<String>) throws -> Void) throws -> [String] {
    guard revision == Self.revision(history) else { throw TakeAuthority.AuthorityError.blocked }
    return try withLegacyLock {
      var refused: [String] = []
      for id in try authority.pendingErasures() {
        do {
          let uri = try authority.erasureAudio(takeID: id)
          let source = try authority.erasureSourceAudio(takeID: id)
          let proof: (String, String?, [(id: String, uri: String)], Set<String>) throws -> [String] = { uri, source, native, live in
            try verify(id: id, uri: uri, source: source, history: history, native: native, live: live,
                       requireHistoryRemoved: true, retiringLegacy: true)
          }
          if uri != nil {
            try authority.beginAudioErasure(takeID: id, winnerVersion: nil, historyRevision: revision, proof: proof) { uri, source in
              guard try audio.removeAudio(uri: uri, source: source) else { throw TakeAuthority.AuthorityError.blocked }
            }
            try authority.finishAudioErasure(takeID: id, historyRevision: revision, proof: proof,
                                             retire: { _, _ in },
                                             verifyAbsent: { try audio.audioAbsent(uri: $0, source: $1) })
          } else if let source {
            try authority.eraseCoveredSource(takeID: id, proof: { source, native, live in _ = try proof(source, nil, native, live) }) { source in
              guard try audio.removeAudio(uri: nil, source: source) else { throw TakeAuthority.AuthorityError.blocked }
            }
          }
          try authority.confirmErasure(takeID: id) { try audio.audioAbsent(uri: uri, source: source) }
        } catch {
          refused.append(id)
        }
      }
      var keep = Set(try refused.map { try LegacyAudioOwnership.owner($0) })
      for reference in try references(history: history, native: []) where reference.source != "history" {
        // Anything but a confirmed absence keeps the owner's records.
        if try audioMayRemain(reference.uri) { keep.insert(try LegacyAudioOwnership.owner(reference.id)) }
      }
      try retire(keep)
      return refused
    }
  }
}
