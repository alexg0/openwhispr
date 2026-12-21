import Foundation

enum NativeCaptureAdmission {
  static func start(expectedTakeID: String, defaults: UserDefaults, authority: TakeAuthority,
                    start: (String) -> Bool) -> Bool {
    Self.start(expectedTakeID: expectedTakeID, ownerIsCurrent: {
      defaults.synchronize() && defaults.string(forKey: "keyboard_recording_job_id") == expectedTakeID
    }, authority: authority, start: start)
  }

  static func start(expectedTakeID: String, ownerIsCurrent: () -> Bool, authority: TakeAuthority,
                    start: (String) -> Bool) -> Bool {
    guard !expectedTakeID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          ownerIsCurrent() else { return false }
    var started = false
    do {
      try authority.admitCapture(takeID: expectedTakeID, ownerIsCurrent: ownerIsCurrent, start: {
        started = start(expectedTakeID)
      })
    } catch {
      return false
    }
    return started
  }
}
