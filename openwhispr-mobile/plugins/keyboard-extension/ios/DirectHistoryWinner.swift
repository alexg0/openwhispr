import Foundation

enum DirectHistoryWinner {
  static func payload(_ record: DirectDictationRecord) throws -> Data {
    guard record.status == .completed, record.engine != DirectDictationRecord.assistantEngine,
          !record.jobId.isEmpty, !record.userId.isEmpty,
          let text = record.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          let completedAt = record.completedAtMs else { throw TakeAuthority.AuthorityError.invalidState }
    let provider = record.isCloud ? "cloud" : "local"
    var row: [String: Any] = [
      "id": record.jobId,
      "jobId": record.jobId,
      "text": text,
      "originalText": record.originalText ?? text,
      "createdAt": completedAt,
      "updatedAt": completedAt,
      "duration": Double(max(0, record.durationMs)) / 1000,
      "provider": provider,
      "requestContext": "keyboard",
      "keyboardTone": record.tone,
      "status": "completed",
      "takeTracked": true,
    ]
    if !record.isCloud { row["localOnly"] = true }
    var run: [String: Any] = [:]
    if !record.isCloud, let model = record.engine { run["speechModel"] = model }
    if let elapsed = record.transcribeMs { run["transcribeMs"] = elapsed }
    if let elapsed = record.cleanupMs { run["cleanupMs"] = elapsed }
    if let elapsed = record.translateMs { run["translateMs"] = elapsed }
    if !run.isEmpty { row["run"] = run }
    if let translatedTo = record.translatedTo { row["translatedTo"] = translatedTo }
    return try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
  }

  static func commit(_ record: DirectDictationRecord, authority: TakeAuthority, transferIDs: [String]) throws -> TakeAuthority.Winner? {
    let row = try payload(record)
    if let existing = try authority.winner(takeID: record.jobId) { return existing }
    let winner: Int?
    if record.isCloud {
      winner = try authority.recordRecoveredSuccess(takeID: record.jobId, ordinal: 0, transferIDs: transferIDs, payload: row)
    } else {
      guard transferIDs.isEmpty else { throw TakeAuthority.AuthorityError.invalidState }
      try authority.bindAttemptProvider(takeID: record.jobId, ordinal: 0, provider: .local)
      winner = try authority.recordVerdict(takeID: record.jobId, ordinal: 0, verdict: .success(row))
    }
    guard winner != nil else { return nil }
    return try authority.winner(takeID: record.jobId)
  }

  static func silence(takeID: String, local: Bool, authority: TakeAuthority) throws -> TakeAuthority.Winner? {
    if local { try authority.bindAttemptProvider(takeID: takeID, ordinal: 0, provider: .local) }
    guard try authority.recordVerdict(takeID: takeID, ordinal: 0, verdict: .silence) != nil else { return nil }
    return try authority.winner(takeID: takeID)
  }

  static func deliver(takeID: String, version: String, authority: TakeAuthority,
                      ownerIsCurrent: () throws -> Bool, insert: (String, String?, String, Bool) throws -> Void) throws {
    try authority.claimInitialDelivery(takeID: takeID, version: version, ownerIsCurrent: ownerIsCurrent) { data in
      guard let row = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            row["id"] as? String == takeID, let text = row["text"] as? String, !text.isEmpty,
            let tone = row["keyboardTone"] as? String else { throw TakeAuthority.AuthorityError.invalidState }
      try insert(text, row["originalText"] as? String, tone, row["localOnly"] as? Bool == true)
    }
  }
}
