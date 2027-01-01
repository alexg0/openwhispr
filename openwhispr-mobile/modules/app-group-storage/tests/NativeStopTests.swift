import Foundation

// Intent, from the request for these settings: a take ending closes the mic or leaves it open for
// the chosen time. The stop method under test is compiled from the module by
// run-native-stop-tests.py; everything it calls is recorded here.
// One log for every stand-in, so the order of the background task and the mic release is checked.
enum Events { static var log: [String] = [] }

final class UIApplication {
  static let shared = UIApplication()
  func beginBackgroundTask(withName: String, expirationHandler: @escaping () -> Void) -> Int {
    Events.log.append("beginTask")
    return 1
  }
}

enum CaptureOwner { case app, keyboard }

class StopHost {
  var currentCaptureOwner: CaptureOwner? = .keyboard
  var dictationMode = true
  func isDictationModeEnabled() -> Bool { dictationMode }
  func shutdownAudioPipeline(reason: String) { calls.append("shutdown") }
  var calls: [String] {
    get { Events.log }
    set { Events.log = newValue }
  }
  var cancelRequested = false
  let audioPipelineLock = NSRecursiveLock()
  let audioStateLock = NSLock()
  var isClipRecording = true
  var recordingFile: Int?
  var recordingFileUrl: URL? = FileManager.default.temporaryDirectory.appendingPathComponent("native-stop-\(UUID().uuidString).wav")
  var recordingConverter: Int?
  var recordingTargetFormat: Int?
  var clipStartedAtMs: Int64 = 0
  var clipStartedUptime: TimeInterval = ProcessInfo.processInfo.systemUptime - 1
  var clipWrittenFrames: Int64 = 16_000
  var clipTargetSampleRate: Double = 16_000
  static let minSpeechDurationMs: Double = 250
  var appGroupId = "native-stop-tests.\(UUID().uuidString)"
  var currentRecordingJobId: String? = "take"
  var latestAudioLevel: Float = 0
  var didLogFileWriteError = false
  var backgroundTaskId = 0
  var takePausedOtherAudio = false
  var idleSeconds: TimeInterval = 600
  var inputFlowing = true

  func logMarker(_ marker: String, extra: String = "") {}
  func sharedRecordingJobId() -> String? { nil }
  func endBackgroundTask() {}
  func stopMeteringTimer() {}
  func removeDarwinStopObserver() {}
  func clearPendingStartRequest() {}
  func addDarwinStartObserver() {}
  func isAudioEngineRunning() -> Bool { true }
  func isInputFlowing() -> Bool { inputFlowing }
  func warmMicIdleSeconds() -> TimeInterval { idleSeconds }
  func setSharedRecordingState(active: Bool, ready: Bool, clearStopRequested: Bool, clearAudioLevel: Bool) {}
  func setKeyboardStatus(_ status: String, detail: String? = nil) {}
  func rewriteAsCanonicalWav(at url: URL) { calls.append("rewriteFile") }
  func fileSizeBytes(for url: URL) -> Int? { 1 }
  func recordingMimeType(for url: URL) -> String { "audio/wav" }
  func sendEvent(_ name: String, _ body: [String: Any]) {}
  let cancelRequestedKey = "keyboard_cancel_requested"
  func releaseWarmMic(reason: String, notifyOthers: Bool = true) { calls.append("release") }
  func resumeOtherAudioKeepingMicWarm() { calls.append("resumeOtherAudio") }
  func setWarmMicState(isWarm: Bool) {}
  func startKeepAliveHeartbeat() {}
  func refreshKeepAliveHeartbeat() {}
  func updateKeepAliveHeartbeat() {}
  func stopKeepAliveHeartbeat() {}
  func resetWarmMicIdleTimer() { calls.append("deadline \(Int(idleSeconds))") }
}

@main
struct NativeStopTests {
  static func main() {
    var failures = 0
    func expect(_ name: String, _ expected: [String], teardownFollows: Bool = false, _ setUp: (Recorder) -> Void) {
      Events.log = []
      let recorder = Recorder()
      defer {
        if let url = recorder.recordingFileUrl { try? FileManager.default.removeItem(at: url) }
        UserDefaults(suiteName: recorder.appGroupId)?.removePersistentDomain(forName: recorder.appGroupId)
      }
      setUp(recorder)
      if recorder.cancelRequested {
        UserDefaults(suiteName: recorder.appGroupId)?.set("1", forKey: "keyboard_cancel_requested")
      }
      recorder.stop(teardownFollows: teardownFollows)
      if recorder.calls != expected {
        failures += 1
        print("FAIL \(name): got \(recorder.calls), expected \(expected)")
      }
    }

    expect("right after holds the transcription task, then releases", ["beginTask", "release", "rewriteFile"]) { $0.idleSeconds = 0 }
    expect("a time sets its deadline after the task", ["beginTask", "deadline 60", "rewriteFile"]) { $0.idleSeconds = 60 }
    expect("a dead input holds the task, then releases", ["beginTask", "release", "rewriteFile"]) { $0.inputFlowing = false }
    expect("paused audio is given back after the task", ["beginTask", "resumeOtherAudio", "rewriteFile"]) { $0.takePausedOtherAudio = true }
    expect("a teardown caller cleans up itself", ["beginTask", "rewriteFile"], teardownFollows: true) { $0.idleSeconds = 0 }
    // An app take settles the mic as a keyboard take does, and shuts the pipeline only outside dictation mode.
    expect("app take with Right after releases the mic", ["rewriteFile", "release"]) { $0.currentCaptureOwner = .app; $0.idleSeconds = 0 }
    expect("app take with a time sets its deadline", ["rewriteFile", "deadline 60"]) { $0.currentCaptureOwner = .app; $0.idleSeconds = 60 }
    expect("app take hands paused audio back", ["rewriteFile", "resumeOtherAudio"]) { $0.currentCaptureOwner = .app; $0.takePausedOtherAudio = true }
    expect("app take with a dead input releases", ["rewriteFile", "release"]) { $0.currentCaptureOwner = .app; $0.inputFlowing = false }
    expect("app take left to teardown settles nothing", ["rewriteFile"], teardownFollows: true) { $0.currentCaptureOwner = .app; $0.idleSeconds = 0 }
    expect("app take outside dictation mode shuts the pipeline", ["rewriteFile", "shutdown"]) { $0.currentCaptureOwner = .app; $0.dictationMode = false }
    // A stalled take (no frames after 250 ms or more) discards the file and releases once.
    expect("a stalled take releases once", ["release"]) { $0.clipWrittenFrames = 0 }
    expect("a cancelled stalled take releases once", ["release"]) { $0.clipWrittenFrames = 0; $0.cancelRequested = true }
    expect("a stalled take left to teardown releases nothing", [], teardownFollows: true) { $0.clipWrittenFrames = 0 }

    if failures > 0 {
      print("\(failures) failure(s)")
      exit(1)
    }
    print("Native stop tests passed")
  }
}
