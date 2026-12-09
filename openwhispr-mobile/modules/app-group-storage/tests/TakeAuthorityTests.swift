import Foundation

@main
struct TakeAuthorityTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let journal = TakeJournal(directory: directory)
    let authority = TakeAuthority(journal: journal)
    let birth = try authority.createTake(id: "keyboard-take-42")
    let retry = try authority.registerRetry(takeID: "keyboard-take-42")
    precondition(birth == 1 && retry == 1)
    var sends = 0
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "retry-1-whole", unit: "whole") { sends += 1 }
      preconditionFailure("Retry passed the pending original")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(sends == 0)
    try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-0", unit: "chunk-0") { sends += 1 }
    try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "original-chunk-1", unit: "chunk-1") { sends += 1 }
    do {
      try authority.admit(takeID: "keyboard-take-42", ordinal: 0, transferID: "duplicate-chunk-0", unit: "chunk-0") { sends += 1 }
      preconditionFailure("A duplicate chunk was admitted")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    precondition(sends == 2)
    try journal.transaction { record, save in
      guard let record else { preconditionFailure("Take was not stored") }
      var state = try JSONDecoder().decode(TakeAuthority.State.self, from: record.payload)
      precondition(state.takes[0].attempts[0].transfers.map(\.id) == ["original-chunk-0", "original-chunk-1"])
      state.takes[0].attempts[0].state = .failed
      try save(JSONEncoder().encode(state))
    }
    try authority.admit(takeID: "keyboard-take-42", ordinal: 1, transferID: "retry-1-whole", unit: "whole") { sends += 1 }
    precondition(sends == 3)
    print("Take authority orders attempts and admits each transfer unit once")
  }
}
