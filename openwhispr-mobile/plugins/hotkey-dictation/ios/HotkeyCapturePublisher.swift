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

  static func deliver(defaults: UserDefaults, authority: TakeAuthority, jobID: String,
                      readClipboard: () -> String?, writeClipboard: (String) -> Void) -> Bool {
    do {
      guard let winner = try authority.winner(takeID: jobID), !winner.silent,
            let payload = winner.payload,
            let row = try JSONSerialization.jsonObject(with: payload) as? [String: Any],
            row["id"] as? String == jobID, let text = row["text"] as? String, !text.isEmpty else { return false }
      let owns = { defaults.synchronize() && defaults.string(forKey: HotkeyKeys.recordingJobId) == jobID }
      try authority.claimInitialDelivery(takeID: jobID, version: winner.version, ownerIsCurrent: owns) { _ in
        guard defaults.string(forKey: HotkeyKeys.pendingTranscriptJobId) == jobID else {
          throw CancellationError.handshakeUnavailable
        }
        defaults.removeObject(forKey: HotkeyKeys.pendingTranscript)
        defaults.removeObject(forKey: HotkeyKeys.pendingTranscriptJobId)
        defaults.set("idle", forKey: HotkeyKeys.transcriptionStatus)
        guard defaults.synchronize() else { throw CancellationError.handshakeUnavailable }
      }
      do {
        try authority.claimInitialCopy(takeID: jobID, version: winner.version, ownerIsCurrent: owns) { _ in
          writeClipboard(text)
        }
        return true
      } catch {
        return readClipboard() == text
      }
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
