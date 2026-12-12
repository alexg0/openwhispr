import Foundation
import Darwin

final class DirectOutboxErasure {
  enum ErasureError: Error { case unreadable, incomplete }
  private static let suffixes = ["partial.m4a", "json", "pcm", "body", "m4a", "wav"]
  private let directory: URL
  private let authority: TakeAuthority
  private let files: FileManager
  private let remove: (URL) throws -> Void

  init(directory: URL, authority: TakeAuthority, files: FileManager = .default,
       remove: ((URL) throws -> Void)? = nil) {
    self.directory = directory
    self.authority = authority
    self.files = files
    self.remove = remove ?? { try files.removeItem(at: $0) }
  }

  /// `proof` runs inside the authority transaction, with the native audio references of every take,
  /// before any file of an id is removed; an id it refuses keeps all of its files.
  func eraseCovered(proof: ((String, [String], [(id: String, uri: String)], Set<String>) throws -> Void)? = nil) throws {
    var inventory: [String: [String]] = [:]
    try authority.eraseCoveredDirectOutbox(read: {
      var metadata = stat()
      if lstat(self.directory.path, &metadata) != 0 {
        if errno == ENOENT { return [] }
        throw ErasureError.unreadable
      }
      guard metadata.st_mode & S_IFMT == S_IFDIR else { throw ErasureError.unreadable }
      let names = try self.files.contentsOfDirectory(atPath: self.directory.path)
      let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
      for name in names {
        guard let suffix = Self.suffixes.first(where: { name.hasSuffix("." + $0) }) else { continue }
        let id = String(name.dropLast(suffix.count + 1))
        guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
          throw ErasureError.unreadable
        }
        inventory[id, default: []].append(name)
      }
      return inventory.keys.sorted()
    }, erase: { ids, native, live in
      guard !ids.isEmpty else { return }
      var failed = false
      for id in ids {
        let names = inventory[id] ?? []
        if let proof {
          do { try proof(id, names, native, live) } catch { failed = true; continue }
        }
        let audio = names.filter { !$0.hasSuffix(".json") }
        var audioFailed = false
        for name in audio {
          do { try self.remove(self.directory.appendingPathComponent(name)) }
          catch { audioFailed = true }
        }
        for name in audio {
          var metadata = stat()
          if lstat(self.directory.appendingPathComponent(name).path, &metadata) == 0 || errno != ENOENT {
            audioFailed = true
          }
        }
        if audioFailed { failed = true; continue }
        for name in names.filter({ $0.hasSuffix(".json") }) {
          do { try self.remove(self.directory.appendingPathComponent(name)) }
          catch { failed = true }
        }
      }
      if failed { throw ErasureError.incomplete }
      let remaining = try self.files.contentsOfDirectory(atPath: self.directory.path)
      if ids.contains(where: { id in (inventory[id] ?? []).contains(where: remaining.contains) }) {
        throw ErasureError.incomplete
      }
    })
  }

  /// Removes one drained job's files after `proof` passes against every reference to any file of
  /// its group; a refused proof, or a file that stays, keeps the manifest so the job is found again.
  func eraseJob(id: String, proof: () throws -> Void) throws {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
      throw ErasureError.unreadable
    }
    try proof()
    let names = Self.suffixes.map { "\(id).\($0)" }
    let present = names.filter { name in
      var metadata = stat()
      return lstat(directory.appendingPathComponent(name).path, &metadata) == 0
    }
    var failed = false
    for name in present where !name.hasSuffix(".json") {
      do { try remove(directory.appendingPathComponent(name)) } catch { failed = true }
    }
    for name in present where !name.hasSuffix(".json") {
      var metadata = stat()
      if lstat(directory.appendingPathComponent(name).path, &metadata) == 0 || errno != ENOENT { failed = true }
    }
    if failed { throw ErasureError.incomplete }
    for name in present where name.hasSuffix(".json") {
      try remove(directory.appendingPathComponent(name))
    }
  }
}
