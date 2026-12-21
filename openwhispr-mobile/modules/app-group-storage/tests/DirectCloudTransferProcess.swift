import Foundation
import Darwin

final class RetentionResult {
  private let lock = NSLock()
  private var failed = false
  func markFailed() { lock.lock(); failed = true; lock.unlock() }
  func didFail() -> Bool { lock.lock(); defer { lock.unlock() }; return failed }
}

@main
struct DirectCloudTransferProcess {
  static func main() throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let action = CommandLine.arguments[2]
    let endpoint = URL(string: CommandLine.arguments[3])!
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let direct = DirectCloudTransfer(authority: authority)
    _ = try authority.createTake(id: "direct-take")
    if action == "blocked" { try authority.clear(verifiedActiveTakeID: nil) }
    let completed = DispatchSemaphore(value: 0)
    let retention = RetentionResult()
    let upload = DirectCloudUpload(session: .shared, transfer: direct, deliver: { $0() })
    let audio = root.appendingPathComponent("audio.m4a")
    try Data("audio".utf8).write(to: audio)
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    do {
      _ = try upload.upload(request, fromFile: audio, takeID: "direct-take", transferID: "direct-transfer", fused: false,
                            authorize: { action != "stale" }) { status, body in
        if status == 0 && body.isEmpty { retention.markFailed() }
        completed.signal()
      }
    } catch {
      if action == "stale" {
        let attempts = try authority.recoveryAttempts(takeID: "direct-take")
        precondition(attempts.first?.transfers.isEmpty == true, "Unauthorized transfer left an admission")
        print("BLOCKED")
        return
      }
      if action == "blocked" { print("BLOCKED"); return }
      throw error
    }
    print("ADMITTED")
    fflush(stdout)
    if action == "clear-after-send" {
      var byte: UInt8 = 0
      guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
      try authority.clear(verifiedActiveTakeID: nil)
      print("CLEARED")
      fflush(stdout)
    }
    guard completed.wait(timeout: .now() + 10) == .success else { throw POSIXError(.ETIMEDOUT) }
    if action == "clear-after-send" {
      precondition(retention.didFail(), "A completion after Clear was retained")
      do {
        _ = try authority.winner(takeID: "direct-take")
        preconditionFailure("A completion after Clear exposed a winner")
      } catch TakeAuthority.AuthorityError.blocked {}
      print("SUPPRESSED")
    } else {
      precondition(!retention.didFail(), "The admitted completion was not retained")
      let verdict = try authority.classifyCloud(takeID: "direct-take", ordinal: 0)
      precondition(verdict == .silence, "The retained whole-file silence was not classified")
      print("SILENCE")
    }
  }
}
