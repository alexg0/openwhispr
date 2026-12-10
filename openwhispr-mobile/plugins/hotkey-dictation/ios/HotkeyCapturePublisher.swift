import Foundation
#if canImport(AppGroupStorage)
internal import AppGroupStorage
#endif

enum HotkeyCapturePublisher {
  private enum CancellationError: Error { case handshakeUnavailable }

  static func cancelStartup(defaults: UserDefaults, authority: TakeAuthority, jobID: String,
                            stoppedAt: Int, notify: () -> Void) -> Bool {
    do {
      try authority.cancelCurrentCapture(takeID: jobID, ownerIsCurrent: {
        defaults.synchronize() && defaults.string(forKey: HotkeyKeys.recordingJobId) == jobID
      }, afterCommit: {
        let timestamp = String(stoppedAt)
        defaults.removeObject(forKey: HotkeyKeys.startRequestedAtMs)
        defaults.set("1", forKey: "keyboard_cancel_requested")
        defaults.set("1", forKey: HotkeyKeys.stopRequested)
        defaults.set(timestamp, forKey: HotkeyKeys.stopRequestedAtMs)
        defaults.set("0", forKey: HotkeyKeys.recordingActive)
        guard defaults.synchronize(), defaults.string(forKey: "keyboard_cancel_requested") == "1",
              defaults.string(forKey: HotkeyKeys.stopRequested) == "1",
              defaults.string(forKey: HotkeyKeys.stopRequestedAtMs) == timestamp else {
          throw CancellationError.handshakeUnavailable
        }
        notify()
      })
      return true
    } catch {
      return false
    }
  }

  static func start(defaults: UserDefaults, authority: TakeAuthority, jobID: String, startedAt: Int,
                    notify: () -> Void) -> Bool {
    do {
      _ = try authority.createPublishedKeyboardCapture(takeID: jobID, defaults: defaults) {
        prepareHotkeyRecording(defaults, jobId: jobID, startedAt: startedAt)
      }
    } catch {
      return false
    }
    notify()
    return true
  }
}
