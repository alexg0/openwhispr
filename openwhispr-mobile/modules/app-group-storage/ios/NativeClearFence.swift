import Foundation

enum NativeLegacyFence {
  static func blocked(authority: TakeAuthority, historyIDs: [String], inventory: () throws -> [String]) throws -> [String] {
    try authority.coverDiscoveredLegacy { Array(Set(try inventory() + historyIDs)).sorted() }
    return try authority.blockedTakeIDs()
  }
}

enum NativeClearFence {
  enum FenceError: Error { case unverifiedActiveCapture }

  static func clear(authority: TakeAuthority, pipelineLock: NSRecursiveLock,
                    directCapture: () throws -> String? = { nil },
                    legacyIDs: () throws -> [String] = { [] },
                    historyIDs: [String] = [], historyAudio: [(id: String, uri: String)] = [],
                    capture: () throws -> (active: Bool, takeID: String?)) throws {
    pipelineLock.lock()
    defer { pipelineLock.unlock() }
    let current = try capture()
    if current.active && (current.takeID?.isEmpty != false) {
      throw FenceError.unverifiedActiveCapture
    }
    try authority.clear(verifiedActiveTake: {
      let direct = try directCapture()
      guard !current.active || direct == nil else { throw FenceError.unverifiedActiveCapture }
      return current.active ? current.takeID : direct
    }, legacyIDs: { Array(Set(try legacyIDs() + historyIDs)).sorted() })
    try authority.stageLegacyAudioErasure { historyAudio }
  }
}
