import Foundation

@main
struct NativeKeyboardDeliveryTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let domain = "NativeKeyboardDeliveryTests-\(UUID().uuidString)"
    guard let defaults = UserDefaults(suiteName: domain) else { preconditionFailure("Cannot open defaults") }
    defer { defaults.removePersistentDomain(forName: domain); defaults.synchronize() }
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let payload = Data("{\"id\":\"take-1\",\"text\":\"The meeting starts at noon.\",\"originalText\":\"the meeting starts at noon\",\"keyboardTone\":\"formal\"}".utf8)
    _ = try authority.createTake(id: "take-1")
    _ = try authority.recordVerdict(takeID: "take-1", ordinal: 0, verdict: .success(payload))
    let version = try authority.winner(takeID: "take-1")!.version
    defaults.set("recording", forKey: "keyboard_transcription_status")
    defaults.set("other-take", forKey: "keyboard_recording_job_id")
    do {
      try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-1", version: version)
      preconditionFailure("Staging ignored the current owner")
    } catch TakeAuthority.AuthorityError.blocked {}
    precondition(defaults.string(forKey: "keyboard_transcription_status") == "recording")
    defaults.set("take-1", forKey: "keyboard_recording_job_id")
    precondition(defaults.synchronize())
    try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-1", version: version)
    precondition(defaults.data(forKey: NativeKeyboardDelivery.pendingKey) != nil)
    precondition(defaults.string(forKey: "keyboard_transcription_status") == "ready")
    defaults.set("other-take", forKey: "keyboard_recording_job_id")
    do {
      _ = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { _ in
        preconditionFailure("The wrong owner received the transcript")
      }
      preconditionFailure("Delivery ignored the current owner")
    } catch TakeAuthority.AuthorityError.blocked {}
    defaults.set("take-1", forKey: "keyboard_recording_job_id")
    var inserted: NativeKeyboardDelivery.Content?
    let consumed = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { inserted = $0 }
    precondition(consumed && inserted?.text == "The meeting starts at noon.")
    precondition(inserted?.originalText == "the meeting starts at noon" && inserted?.tone == "formal",
                 "The original text and captured tone must accompany the same winner")
    precondition(inserted?.localOnly == false, "An ordinary winner was delivered as private")
    precondition(defaults.data(forKey: NativeKeyboardDelivery.pendingKey) == nil)
    let consumedAgain = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { _ in }
    precondition(!consumedAgain)

    _ = try authority.createTake(id: "take-2")
    let second = Data("{\"id\":\"take-2\",\"text\":\"The review is tomorrow.\"}".utf8)
    _ = try authority.recordVerdict(takeID: "take-2", ordinal: 0, verdict: .success(second))
    let secondVersion = try authority.winner(takeID: "take-2")!.version
    defaults.set("take-2", forKey: "keyboard_recording_job_id")
    try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-2", version: secondVersion)
    try authority.clear(verifiedActiveTakeID: nil)
    do {
      _ = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { _ in
        preconditionFailure("A cleared transcript reached the field")
      }
      preconditionFailure("Clear did not fence the staged transcript")
    } catch TakeAuthority.AuthorityError.blocked {}
    _ = try authority.createTake(id: "take-3")
    let third = Data("{\"id\":\"take-3\",\"text\":\"Please send the notes.\"}".utf8)
    _ = try authority.recordVerdict(takeID: "take-3", ordinal: 0, verdict: .success(third))
    let thirdVersion = try authority.winner(takeID: "take-3")!.version
    defaults.set("take-3", forKey: "keyboard_recording_job_id")
    try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-3", version: thirdVersion)
    enum InsertError: Error { case uncertain }
    do {
      _ = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { _ in throw InsertError.uncertain }
      preconditionFailure("An uncertain insertion was reported as successful")
    } catch InsertError.uncertain {}
    do {
      _ = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { _ in
        preconditionFailure("An uncertain insertion replayed")
      }
      preconditionFailure("An uncertain insertion lost its claim")
    } catch TakeAuthority.AuthorityError.blocked {}
    defaults.removeObject(forKey: NativeKeyboardDelivery.pendingKey)
    _ = try authority.createTake(id: "take-4")
    let mismatched = Data("{\"id\":\"other-take\",\"text\":\"Please send the notes.\"}".utf8)
    _ = try authority.recordVerdict(takeID: "take-4", ordinal: 0, verdict: .success(mismatched))
    let fourthVersion = try authority.winner(takeID: "take-4")!.version
    defaults.set("take-4", forKey: "keyboard_recording_job_id")
    do {
      try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-4", version: fourthVersion)
      preconditionFailure("A winner with another take's identity was staged")
    } catch TakeAuthority.AuthorityError.invalidState {}
    precondition(defaults.data(forKey: NativeKeyboardDelivery.pendingKey) == nil)
    _ = try authority.createTake(id: "take-5")
    let privatePayload = Data("{\"id\":\"take-5\",\"text\":\"Private note.\",\"localOnly\":true}".utf8)
    _ = try authority.recordVerdict(takeID: "take-5", ordinal: 0, verdict: .success(privatePayload))
    let fifthVersion = try authority.winner(takeID: "take-5")!.version
    defaults.set("take-5", forKey: "keyboard_recording_job_id")
    precondition(defaults.synchronize())
    try NativeKeyboardDelivery.stage(authority: authority, defaults: defaults, takeID: "take-5", version: fifthVersion)
    var privateInserted: NativeKeyboardDelivery.Content?
    _ = try NativeKeyboardDelivery.consume(authority: authority, defaults: defaults) { privateInserted = $0 }
    precondition(privateInserted?.text == "Private note." && privateInserted?.localOnly == true,
                 "A private staged winner reached the keyboard without its local-only decision")
    print("PASS: Keyboard delivery stages and consumes the exact fenced winner")
  }
}
