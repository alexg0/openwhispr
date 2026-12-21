import Foundation

/// Orders a direct keyboard capture's record and live lease with the shared take fence.
final class DirectCaptureAdmission {
  private let authority: TakeAuthority
  private let lease: DirectCaptureLease
  private var currentTakeID: String?

  init(authority: TakeAuthority, lease: DirectCaptureLease) {
    self.authority = authority
    self.lease = lease
  }

  func begin(takeID: String, context: Data, createRecord: () throws -> Void) throws {
    guard currentTakeID == nil else { throw TakeAuthority.AuthorityError.blocked }
    _ = try authority.createTake(id: takeID, context: context, directOutbox: true, afterCreate: {
      try self.lease.acquireLocked(takeID: takeID, starting: true)
      do {
        try createRecord()
        self.currentTakeID = takeID
      } catch {
        try self.lease.releaseLocked()
        throw error
      }
    })
  }

  func started(takeID: String) throws {
    guard currentTakeID == takeID else { throw TakeAuthority.AuthorityError.blocked }
    try authority.writeDirectOutbox(takeID: takeID) { try lease.activateLocked(takeID: takeID) }
  }

  func stopped(takeID: String, stop: () throws -> Void = {}) throws {
    guard currentTakeID == takeID else { return }
    try lease.release(stop: stop)
    currentTakeID = nil
  }

  func write(takeID: String, write: () throws -> Void) throws {
    try authority.writeDirectOutbox(takeID: takeID, write: write)
  }

  func cancel(takeID: String, stop: () throws -> Void) throws {
    try authority.cancel(takeID: takeID, afterCancel: {
      guard self.currentTakeID == takeID else { return }
      try stop()
      try self.lease.releaseLocked()
      self.currentTakeID = nil
    })
  }
}
