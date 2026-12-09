import Foundation
import Darwin
import SQLite3

@main
struct TakeJournalTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let journal = TakeJournal(directory: directory)
    let first = Data("{\"takeId\":\"keyboard-42\",\"state\":\"recording\"}".utf8)
    let second = Data("{\"takeId\":\"keyboard-42\",\"state\":\"failed\"}".utf8)
    try journal.transaction { record, save in
      precondition(record == nil)
      try save(first)
    }
    try TakeJournal(directory: directory).transaction(afterCommit: { _ in
      let descriptor = open(directory.appendingPathComponent("take-handoff.lock").path, O_RDWR)
      precondition(descriptor >= 0)
      defer { close(descriptor) }
      precondition(flock(descriptor, LOCK_EX | LOCK_NB) != 0)
      var db: OpaquePointer?
      precondition(sqlite3_open_v2(directory.appendingPathComponent("take-journal.sqlite").path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK)
      defer { sqlite3_close(db) }
      var statement: OpaquePointer?
      precondition(sqlite3_prepare_v2(db, "SELECT revision FROM journal WHERE id = 1", -1, &statement, nil) == SQLITE_OK)
      defer { sqlite3_finalize(statement) }
      precondition(sqlite3_step(statement) == SQLITE_ROW && sqlite3_column_int64(statement, 0) == 2)
    }) { record, save in
      precondition(record == TakeJournal.Record(revision: 1, payload: first))
      try save(second)
    }
    enum Refusal: Error { case refused }
    do {
      try journal.transaction { _, save in
        try save(first)
        throw Refusal.refused
      }
      preconditionFailure("A refused transaction committed")
    } catch Refusal.refused {}
    try journal.transaction { record, _ in
      precondition(record == TakeJournal.Record(revision: 2, payload: second))
    }
    let fd = open(directory.appendingPathComponent("take-handoff.lock").path, O_RDWR)
    precondition(fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) == 0)
    do {
      try journal.transaction { _, _ in () }
      preconditionFailure("A held lock was ignored")
    } catch TakeJournal.JournalError.lockUnavailable {}
    flock(fd, LOCK_UN)
    close(fd)
    print("Take journal persistence, rollback and lock checks passed")
  }
}
