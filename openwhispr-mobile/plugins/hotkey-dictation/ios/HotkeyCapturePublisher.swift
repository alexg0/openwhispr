import Foundation
#if canImport(AppGroupStorage)
internal import AppGroupStorage
#endif

enum HotkeyCapturePublisher {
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
