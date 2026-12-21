import Foundation

@main
struct NativeClipboardDeliveryTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let domain = "NativeClipboardDeliveryTests-\(UUID().uuidString)"
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    guard let defaults = UserDefaults(suiteName: domain) else { preconditionFailure() }
    defer { defaults.removePersistentDomain(forName: domain); try? FileManager.default.removeItem(at: root) }
    let authority = TakeAuthority(journal: TakeJournal(directory: root))
    let delivery = NativeClipboardDelivery()
    var count = 3
    var clipboard = "previous text"
    func create(_ id: String) throws -> String {
      _ = try authority.createTake(id: id)
      let payload = try JSONSerialization.data(withJSONObject: ["id": id, "text": "A finished dictation."])
      _ = try authority.recordVerdict(takeID: id, ordinal: 0, verdict: .success(payload))
      return try authority.winner(takeID: id)!.version
    }
    func blocked(_ body: () throws -> Void) throws {
      do { try body(); preconditionFailure("A blocked clipboard action ran") }
      catch TakeAuthority.AuthorityError.blocked {}
    }
    let appVersion = try create("app-take")
    var appOwner = "newer-app-take"
    try blocked { try delivery.copyInitial(authority: authority, takeID: "app-take", version: appVersion, ownerIsCurrent: { appOwner == "app-take" }, readChangeCount: { count }) { clipboard = $0 } }
    precondition(clipboard == "previous text", "An old app take cannot copy")
    appOwner = "app-take"
    try delivery.copyInitial(authority: authority, takeID: "app-take", version: appVersion, ownerIsCurrent: { appOwner == "app-take" }, readChangeCount: { count }) { clipboard = $0 }
    precondition(clipboard == "A finished dictation.", "The current app owner copies its winner")
    try blocked { try delivery.copyInitial(authority: authority, takeID: "app-take", version: appVersion, ownerIsCurrent: { appOwner == "app-take" }, readChangeCount: { count }) { clipboard = $0 } }
    let initial = try create("initial-take")
    defaults.set("another-take", forKey: "keyboard_recording_job_id")
    try blocked { try delivery.copyInitial(authority: authority, defaults: defaults, takeID: "initial-take", version: initial, readChangeCount: { count }) { clipboard = $0 } }
    defaults.set("initial-take", forKey: "keyboard_recording_job_id")
    try delivery.copyInitial(authority: authority, defaults: defaults, takeID: "initial-take", version: initial, readChangeCount: { count }) { clipboard = $0 }
    precondition(clipboard == "A finished dictation.", "Initial copy must write the winner")
    try blocked { try delivery.copyInitial(authority: authority, defaults: defaults, takeID: "initial-take", version: initial, readChangeCount: { count }) { clipboard = $0 } }
    let uncertainInitial = try create("uncertain-initial")
    defaults.set("uncertain-initial", forKey: "keyboard_recording_job_id")
    enum CopyError: Error { case uncertain }
    do {
      try delivery.copyInitial(authority: authority, defaults: defaults, takeID: "uncertain-initial", version: uncertainInitial, readChangeCount: { count }) { _ in throw CopyError.uncertain }
      preconditionFailure("An uncertain initial write reported success")
    } catch CopyError.uncertain {}
    try blocked { _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "uncertain-initial", version: uncertainInitial, readChangeCount: { count }) { clipboard = $0 } }
    let second = try create("deferred-take")
    defaults.set("another-take", forKey: "keyboard_recording_job_id")
    try blocked { try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "deferred-take", version: second, readChangeCount: { count }) }
    defaults.set("deferred-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "deferred-take", version: second, readChangeCount: { count })
    clipboard = "a manual copy"; count += 1
    let stale = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "deferred-take", version: second, readChangeCount: { count }) { clipboard = $0 }
    precondition(!stale && clipboard == "a manual copy", "A manual copy must not be replaced")
    let third = try create("continuous-take")
    defaults.set("continuous-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "continuous-take", version: third, readChangeCount: { count })
    let copied = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "continuous-take", version: third, readChangeCount: { count }) { clipboard = $0 }
    precondition(copied && clipboard == "A finished dictation.", "An unchanged baseline permits one copy")
    try blocked { _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "continuous-take", version: third, readChangeCount: { count }) { clipboard = $0 } }
    let fourth = try create("restarted-take")
    defaults.set("restarted-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "restarted-take", version: fourth, readChangeCount: { count })
    clipboard = "still mine"
    let restarted = try NativeClipboardDelivery().copyDeferred(authority: authority, defaults: defaults, takeID: "restarted-take", version: fourth, readChangeCount: { count }) { clipboard = $0 }
    precondition(!restarted && clipboard == "still mine", "A process replacement cannot prove pasteboard continuity")
    let fifth = try create("owner-changed-take")
    defaults.set("owner-changed-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "owner-changed-take", version: fifth, readChangeCount: { count })
    defaults.set("another-take", forKey: "keyboard_recording_job_id")
    try blocked { _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "owner-changed-take", version: fifth, readChangeCount: { count }) { clipboard = $0 } }
    precondition(clipboard == "still mine", "An old owner cannot write the clipboard")
    let sixth = try create("cleared-take")
    defaults.set("cleared-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "cleared-take", version: sixth, readChangeCount: { count })
    try authority.clear(verifiedActiveTakeID: nil)
    try blocked { _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "cleared-take", version: sixth, readChangeCount: { count }) { clipboard = $0 } }
    precondition(clipboard == "still mine", "Clear blocks a prepared clipboard write")
    let seventh = try create("uncertain-take")
    defaults.set("uncertain-take", forKey: "keyboard_recording_job_id")
    try delivery.prepareDeferred(authority: authority, defaults: defaults, takeID: "uncertain-take", version: seventh, readChangeCount: { count })
    do {
      _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "uncertain-take", version: seventh, readChangeCount: { count }) { _ in throw CopyError.uncertain }
      preconditionFailure("An uncertain write reported success")
    } catch CopyError.uncertain {}
    try blocked { _ = try delivery.copyDeferred(authority: authority, defaults: defaults, takeID: "uncertain-take", version: seventh, readChangeCount: { count }) { clipboard = $0 } }
    print("PASS: Clipboard delivery keeps owner, baseline and process continuity")
  }
}
