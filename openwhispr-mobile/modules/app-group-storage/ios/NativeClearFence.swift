import Foundation

enum NativeClearFence {
  enum FenceError: Error { case unverifiedActiveCapture }

  static func clear(authority: TakeAuthority, pipelineLock: NSRecursiveLock,
                    capture: () throws -> (active: Bool, takeID: String?)) throws {
    pipelineLock.lock()
    defer { pipelineLock.unlock() }
    let current = try capture()
    if current.active && (current.takeID?.isEmpty != false) {
      throw FenceError.unverifiedActiveCapture
    }
    try authority.clear(verifiedActiveTakeID: current.active ? current.takeID : nil)
  }
}
