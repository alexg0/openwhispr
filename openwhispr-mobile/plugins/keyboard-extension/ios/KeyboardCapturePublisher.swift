import Foundation

enum KeyboardCapturePublisher {
  static func start(defaults: UserDefaults, authority: TakeAuthority, jobID: String, startedAt: Int64,
                    notify: () -> Void) -> Bool {
    do {
      try publish(defaults: defaults, authority: authority, jobID: jobID, startedAt: startedAt)
    } catch {
      return false
    }
    notify()
    return true
  }

  static func cancel(defaults: UserDefaults, authority: TakeAuthority, jobID: String,
                     afterCommit: () throws -> Void) -> Bool {
    do {
      try authority.cancelCurrentCapture(takeID: jobID, ownerIsCurrent: {
        defaults.synchronize() && defaults.string(forKey: "keyboard_recording_job_id") == jobID
      }, afterCommit: afterCommit)
      return true
    } catch {
      return false
    }
  }

  static func publish(defaults: UserDefaults, authority: TakeAuthority, jobID: String, startedAt: Int64) throws {
    _ = try authority.createPublishedKeyboardCapture(takeID: jobID, defaults: defaults) {
      defaults.set("0", forKey: "keyboard_stop_requested")
      defaults.removeObject(forKey: "keyboard_cancel_requested")
      defaults.removeObject(forKey: "keyboard_stop_requested_at_ms")
      defaults.set("0", forKey: "keyboard_recording_active")
      defaults.removeObject(forKey: "keyboard_audio_level")
      defaults.removeObject(forKey: "keyboard_pending_transcript")
      defaults.removeObject(forKey: "keyboard_pending_transcript_job_id")
      defaults.removeObject(forKey: "keyboard_orphaned_raw_transcript")
      defaults.removeObject(forKey: "keyboard_orphaned_raw_transcript_job_id")
      defaults.set(String(startedAt), forKey: "keyboard_start_requested_at_ms")
      defaults.set("recording", forKey: "keyboard_transcription_status")
      defaults.set(String(startedAt), forKey: "keyboard_transcription_status_updated_at_ms")
      defaults.removeObject(forKey: "keyboard_transcription_error")
    }
  }
}
