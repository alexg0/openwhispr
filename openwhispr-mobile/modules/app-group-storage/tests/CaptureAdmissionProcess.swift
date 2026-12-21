import Foundation
import Darwin

@main
struct CaptureAdmissionProcess {
  static func main() throws {
    let arguments = CommandLine.arguments
    let directory = URL(fileURLWithPath: arguments[1], isDirectory: true)
    let action = arguments[2]
    let takeID = arguments[3]
    let authority = TakeAuthority(journal: TakeJournal(directory: directory))
    if action == "create" {
      _ = try authority.createTake(id: takeID)
      return
    }
    if action == "clear" {
      do { try authority.clear(verifiedActiveTakeID: nil); print("CLEARED") }
      catch TakeJournal.JournalError.lockUnavailable { print("LOCK_UNAVAILABLE") }
      return
    }
    if action == "direct-write" || action == "direct-write-held" {
      do {
        try authority.writeDirectOutbox(takeID: takeID) {
          if action == "direct-write-held" {
            print("WRITE_LOCKED")
            fflush(stdout)
            var byte: UInt8 = 0
            guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
          }
          try Data("record".utf8).write(to: directory.appendingPathComponent("direct-record"))
        }
        print("WROTE")
      } catch TakeAuthority.AuthorityError.blocked { print("BLOCKED") }
      return
    }
    if action == "exit-during-publication" {
      _ = try authority.createPublishedCapture(takeID: takeID, publish: {
        try Data(takeID.utf8).write(to: directory.appendingPathComponent("owner"))
        _exit(0)
      }, ownerIsCurrent: { true })
      return
    }
    if action == "publish" {
      try authority.markCapturePublished(takeID: takeID, ownerIsCurrent: {
        (try String(contentsOf: directory.appendingPathComponent("owner"), encoding: .utf8)) == takeID
      })
      return
    }
    if action == "cancel-held" || action == "exit-after-cancel" {
      try authority.cancelCurrentCapture(takeID: takeID, ownerIsCurrent: {
        (try String(contentsOf: directory.appendingPathComponent("owner"), encoding: .utf8)) == takeID
      }, afterCommit: {
        print("CANCEL_COMMITTED")
        fflush(stdout)
        if action == "exit-after-cancel" { _exit(0) }
        var byte: UInt8 = 0
        guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
        try Data("cancelled".utf8).write(to: directory.appendingPathComponent("cancel-effect"))
      })
      return
    }
    print("READY")
    fflush(stdout)
    do {
      try authority.admitCapture(takeID: takeID, ownerIsCurrent: {
        (try String(contentsOf: directory.appendingPathComponent("owner"), encoding: .utf8)) == takeID
      }, start: {
        if action == "exit-after-admission" { _exit(0) }
        try Data("started".utf8).write(to: directory.appendingPathComponent("started"))
      })
      print("STARTED")
    } catch TakeAuthority.AuthorityError.blocked {
      print("BLOCKED")
    } catch TakeJournal.JournalError.lockUnavailable {
      print("LOCK_UNAVAILABLE")
    }
  }
}
