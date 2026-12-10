import Foundation
import SQLite3
import Darwin

/// Serializes native take decisions and their effects across App Group processes.
public final class TakeJournal {
  enum JournalError: Error {
    case lockUnavailable
    case database(Int32)
    case invalidRecord
  }

  struct Record: Equatable {
    let revision: Int64
    let payload: Data
  }

  private let directory: URL

  public init(directory: URL) {
    self.directory = directory
  }

  struct LegacyMarkers: Codable, Equatable {
    var cutoff: Int64?
    var exemption: String?
    var dropped: [String]

    func allows(_ takeID: String?) throws -> Bool {
      guard let takeID, !takeID.isEmpty else { return cutoff == nil && dropped.isEmpty }
      let originalID = takeID.replacingOccurrences(of: "-retry-[0-9]+$", with: "", options: .regularExpression)
      if dropped.contains(takeID) || dropped.contains(originalID) { return false }
      if let cutoff {
        guard let birth = Int64(originalID.prefix { $0 != "-" }) else { throw JournalError.invalidRecord }
        if birth <= cutoff && exemption != originalID { return false }
      }
      return true
    }

    mutating func merge(_ incoming: LegacyMarkers) throws {
      if let next = incoming.cutoff {
        if let current = cutoff {
          if current == next && exemption != incoming.exemption { throw JournalError.invalidRecord }
          if next > current { cutoff = next; exemption = incoming.exemption }
        } else {
          cutoff = next
          exemption = incoming.exemption
        }
      }
      dropped = Array(Set(dropped + incoming.dropped)).sorted()
    }
  }

  func legacyMarkers() throws -> LegacyMarkers {
    let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
    func marker(_ suffix: String) throws -> String? {
      let matching = names.filter { $0.hasSuffix("." + suffix) }
      guard matching.count <= 1 else { throw JournalError.invalidRecord }
      guard let name = matching.first else { return nil }
      do { return try String(contentsOf: directory.appendingPathComponent(name), encoding: .utf8) }
      catch { throw JournalError.invalidRecord }
    }
    let cancelled = try marker("keyboard_cancel_job_id")
    let discarded = try marker("keyboard_cloud_discarded")
    let cutoff = try marker("keyboard_cleared_before")
    let dropped = [cancelled, discarded].compactMap { $0 }.flatMap { $0.split(separator: ",").map(String.init) }
    guard let cutoff else { return LegacyMarkers(cutoff: nil, exemption: nil, dropped: dropped) }
    let parts = cutoff.split(separator: ",", omittingEmptySubsequences: false)
    guard parts.count <= 2, let first = parts.first, let threshold = Int64(first), threshold >= 0 else {
      throw JournalError.invalidRecord
    }
    let exemption = parts.count == 2 && !parts[1].isEmpty ? String(parts[1]) : nil
    return LegacyMarkers(cutoff: threshold, exemption: exemption, dropped: dropped)
  }

  func transaction<T>(
    afterCommit: (T) throws -> Void = { _ in },
    _ body: (Record?, (Data) throws -> Void) throws -> T
  ) throws -> T {
    let lockPath = directory.appendingPathComponent("take-handoff.lock").path
    let fd = open(lockPath, O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw JournalError.lockUnavailable }
    defer { close(fd) }
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    while flock(fd, LOCK_EX | LOCK_NB) != 0 {
      guard errno == EWOULDBLOCK || errno == EINTR else { throw JournalError.lockUnavailable }
      guard ProcessInfo.processInfo.systemUptime < deadline else { throw JournalError.lockUnavailable }
      usleep(10_000)
    }
    defer { flock(fd, LOCK_UN) }

    var db: OpaquePointer?
    let status = sqlite3_open_v2(
      directory.appendingPathComponent("take-journal.sqlite").path,
      &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil
    )
    guard status == SQLITE_OK, let db else {
      if let db { sqlite3_close(db) }
      throw JournalError.database(status)
    }
    defer { sqlite3_close(db) }
    try execute(db, "PRAGMA synchronous=FULL")
    try execute(db, "PRAGMA secure_delete=ON")
    try execute(db, "BEGIN IMMEDIATE")
    var committed = false
    defer { if !committed { sqlite3_exec(db, "ROLLBACK", nil, nil, nil) } }
    var versionStatement: OpaquePointer?
    let versionStatus = sqlite3_prepare_v2(db, "PRAGMA user_version", -1, &versionStatement, nil)
    guard versionStatus == SQLITE_OK, let versionStatement else { throw JournalError.database(versionStatus) }
    let versionStep = sqlite3_step(versionStatement)
    let version = sqlite3_column_int(versionStatement, 0)
    sqlite3_finalize(versionStatement)
    guard versionStep == SQLITE_ROW, version == 0 || version == 1 else { throw JournalError.invalidRecord }
    try execute(db, "CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, payload BLOB NOT NULL)")
    if version == 0 { try execute(db, "PRAGMA user_version = 1") }
    let record = try read(db)
    var written = false
    let result = try body(record) { payload in
      guard !written, record?.revision != Int64.max else { throw JournalError.invalidRecord }
      try self.write(db, revision: (record?.revision ?? 0) + 1, payload: payload)
      written = true
    }
    try execute(db, "COMMIT")
    committed = true
    try afterCommit(result)
    return result
  }

  private func execute(_ db: OpaquePointer, _ sql: String) throws {
    let status = sqlite3_exec(db, sql, nil, nil, nil)
    guard status == SQLITE_OK else { throw JournalError.database(status) }
  }

  private func read(_ db: OpaquePointer) throws -> Record? {
    var statement: OpaquePointer?
    let status = sqlite3_prepare_v2(db, "SELECT revision, payload FROM journal WHERE id = 1", -1, &statement, nil)
    guard status == SQLITE_OK, let statement else { throw JournalError.database(status) }
    defer { sqlite3_finalize(statement) }
    let step = sqlite3_step(statement)
    if step == SQLITE_DONE { return nil }
    guard step == SQLITE_ROW, sqlite3_column_type(statement, 0) == SQLITE_INTEGER,
          sqlite3_column_type(statement, 1) == SQLITE_BLOB else { throw JournalError.invalidRecord }
    let revision = sqlite3_column_int64(statement, 0)
    let count = Int(sqlite3_column_bytes(statement, 1))
    guard revision > 0, count > 0, let bytes = sqlite3_column_blob(statement, 1) else {
      throw JournalError.invalidRecord
    }
    return Record(revision: revision, payload: Data(bytes: bytes, count: count))
  }

  private func write(_ db: OpaquePointer, revision: Int64, payload: Data) throws {
    guard !payload.isEmpty, payload.count <= Int(Int32.max), revision > 0 else { throw JournalError.invalidRecord }
    var statement: OpaquePointer?
    let status = sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO journal (id, revision, payload) VALUES (1, ?, ?)", -1, &statement, nil)
    guard status == SQLITE_OK, let statement else { throw JournalError.database(status) }
    defer { sqlite3_finalize(statement) }
    sqlite3_bind_int64(statement, 1, revision)
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    let bind = payload.withUnsafeBytes { bytes in
      sqlite3_bind_blob(statement, 2, bytes.baseAddress, Int32(bytes.count), transient)
    }
    guard bind == SQLITE_OK else { throw JournalError.database(bind) }
    let step = sqlite3_step(statement)
    guard step == SQLITE_DONE else { throw JournalError.database(step) }
  }
}
