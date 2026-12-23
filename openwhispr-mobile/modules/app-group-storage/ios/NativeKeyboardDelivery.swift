import Foundation

enum NativeKeyboardDelivery {
  private struct Envelope: Codable, Equatable {
    let takeID: String
    let version: String
  }

  struct Content {
    let text: String
    let originalText: String?
    let tone: String
    /// The take's own Offline decision, written with its winner; never today's setting.
    var localOnly: Bool = false
  }

  static let pendingKey = "keyboard_guarded_delivery"
  private static let ownerKey = "keyboard_recording_job_id"

  static func stage(authority: TakeAuthority, defaults: UserDefaults, takeID: String, version: String) throws {
    let envelope = Envelope(takeID: takeID, version: version)
    let encoded = try JSONEncoder().encode(envelope)
    try authority.stageInitialDelivery(takeID: takeID, version: version, ownerIsCurrent: {
      defaults.synchronize() && defaults.string(forKey: ownerKey) == takeID
    }) { payload in
      guard let object = try JSONSerialization.jsonObject(with: payload) as? [String: Any],
            object["id"] as? String == takeID,
            let text = object["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw TakeAuthority.AuthorityError.invalidState
      }
      defaults.set(encoded, forKey: pendingKey)
      defaults.set("ready", forKey: "keyboard_transcription_status")
      defaults.set(String(Int(Date().timeIntervalSince1970 * 1000)), forKey: "keyboard_transcription_status_updated_at_ms")
      defaults.removeObject(forKey: "keyboard_transcription_error")
      guard defaults.synchronize(), defaults.data(forKey: pendingKey) == encoded,
            defaults.string(forKey: "keyboard_transcription_status") == "ready" else {
        throw TakeAuthority.AuthorityError.invalidState
      }
    }
  }

  static func consume(authority: TakeAuthority, defaults: UserDefaults,
                      insert: (Content) throws -> Void) throws -> Bool {
    guard let data = defaults.data(forKey: pendingKey) else { return false }
    let envelope = try JSONDecoder().decode(Envelope.self, from: data)
    try authority.claimInitialDelivery(takeID: envelope.takeID, version: envelope.version, ownerIsCurrent: {
      defaults.synchronize() && defaults.string(forKey: ownerKey) == envelope.takeID &&
        defaults.data(forKey: pendingKey) == data
    }) { payload in
      guard let object = try JSONSerialization.jsonObject(with: payload) as? [String: Any],
            object["id"] as? String == envelope.takeID,
            let text = object["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw TakeAuthority.AuthorityError.invalidState
      }
      try insert(Content(text: text, originalText: object["originalText"] as? String,
                         tone: object["keyboardTone"] as? String ?? "default",
                         localOnly: object["localOnly"] as? Bool == true))
      defaults.removeObject(forKey: pendingKey)
      guard defaults.synchronize(), defaults.data(forKey: pendingKey) == nil else {
        throw TakeAuthority.AuthorityError.invalidState
      }
    }
    return true
  }
}
