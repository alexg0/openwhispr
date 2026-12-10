import Foundation
import Darwin

@main
struct DirectCaptureLeaseProcess {
  static func main() throws {
    let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let action = CommandLine.arguments[2]
    let takeID = CommandLine.arguments[3]
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    let lease = DirectCaptureLease(directory: directory, journal: journal)
    switch action {
    case "capture":
      _ = try authority.createTake(id: takeID, context: Data("context".utf8))
      try authority.writeDirectOutbox(takeID: takeID) { try lease.acquireLocked(takeID: takeID) }
      print("CAPTURING")
      fflush(stdout)
      var byte: UInt8 = 0
      guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
      try lease.release()
    case "clear":
      try authority.clear(verifiedActiveTake: { try lease.activeTakeLocked() })
      print("CLEARED")
    case "read":
      do { _ = try authority.context(takeID: takeID); print("LIVE") }
      catch TakeAuthority.AuthorityError.blocked { print("BLOCKED") }
    default:
      throw POSIXError(.EINVAL)
    }
  }
}
