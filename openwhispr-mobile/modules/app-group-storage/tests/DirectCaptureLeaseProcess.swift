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
    let admission = DirectCaptureAdmission(authority: authority, lease: lease)
    switch action {
    case "capture":
      try admission.begin(takeID: takeID, context: Data("context".utf8), createRecord: {})
      try admission.started(takeID: takeID)
      print("CAPTURING")
      fflush(stdout)
      var byte: UInt8 = 0
      guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
      try admission.stopped(takeID: takeID) {
        if byte == 115 {
          print("STOPPING")
          fflush(stdout)
          guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
        }
      }
    case "starting":
      try admission.begin(takeID: takeID, context: Data("context".utf8), createRecord: {})
      print("STARTING")
      fflush(stdout)
      var byte: UInt8 = 0
      guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
      try admission.started(takeID: takeID)
      print("CAPTURING")
      fflush(stdout)
      guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
      try admission.stopped(takeID: takeID)
    case "clear-before-start":
      try admission.begin(takeID: takeID, context: Data("context".utf8), createRecord: {})
      try authority.clear(verifiedActiveTakeID: nil)
      do {
        try admission.started(takeID: takeID)
        preconditionFailure("A covered capture acquired a lease")
      } catch TakeAuthority.AuthorityError.blocked {}
      print("BLOCKED")
    case "cancel-check":
      try admission.begin(takeID: "first", context: Data("context".utf8), createRecord: {})
      try admission.started(takeID: "first")
      var stops = 0
      try admission.cancel(takeID: "first") { stops += 1 }
      guard stops == 1 else { throw POSIXError(.EINVAL) }
      try admission.begin(takeID: "second", context: Data("context".utf8), createRecord: {})
      try admission.started(takeID: "second")
      try admission.cancel(takeID: "first") { stops += 1 }
      precondition(stops == 1, "A stale cancel stopped the newer capture")
      guard try authority.context(takeID: "second") != nil else { throw POSIXError(.EINVAL) }
      try admission.stopped(takeID: "second")
      print("CANCELLED")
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
