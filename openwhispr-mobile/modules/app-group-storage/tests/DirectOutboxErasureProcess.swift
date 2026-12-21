import Foundation
import Darwin

@main
struct DirectOutboxErasureProcess {
  static func main() throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let folder = root.appendingPathComponent("direct-dictations")
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    switch CommandLine.arguments[2] {
    case "prepare":
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      _ = try authority.createTake(id: "old")
      try Data("old".utf8).write(to: folder.appendingPathComponent("old.json"))
      try authority.clear(verifiedActiveTakeID: nil)
    case "erase":
      let eraser = DirectOutboxErasure(directory: folder, authority: authority, remove: { url in
        print("ERASING")
        fflush(stdout)
        var byte: UInt8 = 0
        guard read(STDIN_FILENO, &byte, 1) == 1 else { throw POSIXError(.EIO) }
        try FileManager.default.removeItem(at: url)
      })
      try eraser.eraseCovered()
      print("ERASED")
    case "write":
      print("ATTEMPTING")
      fflush(stdout)
      _ = try authority.createTake(id: "new", afterCreate: {
        try Data("new".utf8).write(to: folder.appendingPathComponent("new.json"))
      })
      print("WRITTEN")
    default: throw POSIXError(.EINVAL)
    }
  }
}
