import Foundation
import CoreFoundation
import Darwin

enum LegacyCloudRecovery {
  enum RecoveryError: Error { case unreadable, invalidRecord }

  struct Entry: Equatable {
    let jobID: String
    let audioURL: URL
    let usageID: String?
    let discarded: Bool
  }

  static func stageCovered(authority: TakeAuthority, file: URL, cacheDirectory: URL,
                           handoffAudio: () throws -> [(id: String, uri: String)] = { [] },
                           inventory: () throws -> [String]) throws {
    _ = try NativeLegacyFence.blocked(authority: authority, historyIDs: [], inventory: inventory)
    // Read before the journal transaction opens: the handoff inventory reads the journal itself.
    let handoff = try handoffAudio()
    try authority.stageLegacyAudioErasure {
      let cloud = try read(file: file, cacheDirectory: cacheDirectory).map { (id: $0.jobID, uri: $0.audioURL.absoluteString) }
      let taken = Set(cloud.map(\.id))
      return cloud + handoff.filter { !taken.contains($0.id) }
    }
  }

  /// `keeping` names takes whose audio erasure was refused: their records stay until a later
  /// proof deletes the audio, so a record never outlives its audio's verification or vice versa.
  static func retireCovered(authority: TakeAuthority, file: URL, cacheDirectory: URL,
                            keeping: (String) -> Bool = { _ in false }) throws {
    try authority.withCoveredLegacy(read: {
      try read(file: file, cacheDirectory: cacheDirectory).map(\.jobID).filter { !keeping($0) }
    }) { covered in
      guard !covered.isEmpty else { return }
      guard let data = try contents(file: file),
            let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw RecoveryError.unreadable }
      let entries = try decode(data: data, cacheDirectory: cacheDirectory)
      let coveredIDs = Set(covered)
      for entry in entries where coveredIDs.contains(entry.jobID) {
        var metadata = stat()
        if lstat(entry.audioURL.path, &metadata) == 0 { throw RecoveryError.unreadable }
        guard errno == ENOENT else { throw RecoveryError.unreadable }
      }
      let kept = rows.filter { row in
        guard let id = row["jobId"] as? String else { return true }
        return !coveredIDs.contains(id)
      }
      let replacement = try JSONSerialization.data(withJSONObject: kept, options: [.sortedKeys])
      try replacement.write(to: file, options: .atomic)
      guard try contents(file: file) == replacement else { throw RecoveryError.unreadable }
    }
  }

  static func read(file: URL, cacheDirectory: URL) throws -> [Entry] {
    guard let data = try contents(file: file) else { return [] }
    return try decode(data: data, cacheDirectory: cacheDirectory)
  }

  static func contents(file: URL) throws -> Data? {
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW)
    if fd < 0 {
      if errno == ENOENT { return nil }
      throw RecoveryError.unreadable
    }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? handle.close() }
    var metadata = stat()
    guard fstat(fd, &metadata) == 0, metadata.st_mode & S_IFMT == S_IFREG,
          metadata.st_size >= 0, metadata.st_size <= 4_000_000 else { throw RecoveryError.unreadable }
    if metadata.st_size == 0 { return Data() }
    guard let data = try handle.readToEnd(), data.count == metadata.st_size else { throw RecoveryError.unreadable }
    return data
  }

  private static func decode(data: Data, cacheDirectory: URL) throws -> [Entry] {
    guard let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
      throw RecoveryError.unreadable
    }
    let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
    var ids = Set<String>()
    var paths = Set<String>()
    return try rows.map { row in
      guard let version = row["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
            version.intValue == 1, version.doubleValue == 1,
            let id = row["jobId"] as? String, !id.isEmpty, id.utf8.count <= 128,
            let raw = row["audioUri"] as? String, let url = URL(string: raw), url.isFileURL,
            url.query == nil, url.fragment == nil,
            !raw.contains("/../"), url.deletingLastPathComponent().lastPathComponent == "transcript-audio",
            ["Cache", "Caches", "cache", "caches"].contains(url.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent),
            !url.lastPathComponent.isEmpty, url.lastPathComponent != ".", url.lastPathComponent != "..",
            url.lastPathComponent.unicodeScalars.allSatisfy({ safe.contains($0) }),
            ids.insert(id).inserted, paths.insert(url.lastPathComponent).inserted else {
        throw RecoveryError.invalidRecord
      }
      if let usage = row["usageId"], !(usage is NSNull) {
        guard let value = usage as? String, !value.isEmpty, value.utf8.count <= 128 else {
          throw RecoveryError.invalidRecord
        }
      }
      if let flag = row["discarded"], !(flag is NSNull) {
        guard let number = flag as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
          throw RecoveryError.invalidRecord
        }
      }
      return Entry(jobID: id,
                   audioURL: cacheDirectory.appendingPathComponent("transcript-audio", isDirectory: true).appendingPathComponent(url.lastPathComponent),
                   usageID: row["usageId"] as? String, discarded: row["discarded"] as? Bool == true)
    }
  }
}
