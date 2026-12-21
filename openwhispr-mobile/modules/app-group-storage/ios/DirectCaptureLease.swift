import Foundation
import Darwin

/// The keyboard holds this process-owned lock until it ends its direct capture under the take lock.
final class DirectCaptureLease {
  enum LeaseError: Error { case unavailable, invalidOwner }
  private let directory: URL
  private let journal: TakeJournal
  private var descriptor: Int32 = -1

  init(directory: URL, journal: TakeJournal) {
    self.directory = directory
    self.journal = journal
  }

  private var lockURL: URL { directory.appendingPathComponent("direct-capture.lock") }
  private var ownerURL: URL { directory.appendingPathComponent("direct-capture-owner") }

  private static func valid(_ id: String) -> Bool {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    return !id.isEmpty && id.utf8.count <= 80 && id.unicodeScalars.allSatisfy { allowed.contains($0) }
  }

  func acquireLocked(takeID: String, starting: Bool = false) throws {
    guard descriptor < 0, Self.valid(takeID) else { throw LeaseError.invalidOwner }
    let fd = open(lockURL.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw LeaseError.unavailable }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { close(fd); throw LeaseError.unavailable }
    do {
      try Data((starting ? "starting:" + takeID : takeID).utf8).write(to: ownerURL, options: .atomic)
      descriptor = fd
    } catch {
      flock(fd, LOCK_UN)
      close(fd)
      throw error
    }
  }

  func activateLocked(takeID: String) throws {
    guard descriptor >= 0, Self.valid(takeID),
          try String(contentsOf: ownerURL, encoding: .utf8) == "starting:" + takeID else {
      throw LeaseError.invalidOwner
    }
    try Data(takeID.utf8).write(to: ownerURL, options: .atomic)
  }

  /// Called while the authority holds the take lock. A dead process cannot retain flock.
  func activeTakeLocked() throws -> String? {
    let fd = open(lockURL.path, O_RDWR | O_CLOEXEC | O_NOFOLLOW)
    if fd < 0 {
      guard errno == ENOENT else { throw LeaseError.unavailable }
      var metadata = stat()
      guard lstat(ownerURL.path, &metadata) != 0, errno == ENOENT else { throw LeaseError.unavailable }
      return nil
    }
    defer { close(fd) }
    if flock(fd, LOCK_EX | LOCK_NB) == 0 {
      flock(fd, LOCK_UN)
      return nil
    }
    guard errno == EWOULDBLOCK else { throw LeaseError.unavailable }
    let data = try Data(contentsOf: ownerURL)
    guard let id = String(data: data, encoding: .utf8), Self.valid(id) else { throw LeaseError.invalidOwner }
    return id
  }

  func releaseLocked() throws {
    guard descriptor >= 0 else { return }
    try FileManager.default.removeItem(at: ownerURL)
    flock(descriptor, LOCK_UN)
    close(descriptor)
    descriptor = -1
  }

  func release(stop: () throws -> Void = {}) throws {
    try journal.transaction(afterCommit: { _ in
      try stop()
      try self.releaseLocked()
    }) { _, _ in () }
  }

  deinit {
    if descriptor >= 0 { close(descriptor) }
  }
}
