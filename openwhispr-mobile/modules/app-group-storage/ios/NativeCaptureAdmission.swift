import Foundation

enum NativeCaptureAdmission {
  static func start(expectedTakeID: String, defaults: UserDefaults, authority: TakeAuthority,
                    start: (String) -> Bool) -> Bool {
    let ownerKey = "keyboard_recording_job_id"
    guard !expectedTakeID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          defaults.synchronize(), defaults.string(forKey: ownerKey) == expectedTakeID else { return false }
    let takeID = expectedTakeID
    var started = false
    do {
      try authority.admitCapture(takeID: takeID, ownerIsCurrent: {
        defaults.synchronize() && defaults.string(forKey: ownerKey) == takeID
      }, start: {
        started = start(takeID)
      })
    } catch {
      return false
    }
    return started
  }
}
