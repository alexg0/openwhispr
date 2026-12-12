import Foundation

// Intent, from the request for these settings: a take ending closes the mic or leaves it open for
// the chosen time. The stop method under test is compiled from the module by
// run-native-stop-tests.py; everything it calls is recorded here.
final class UIApplication {
  static let shared = UIApplication()
  func beginBackgroundTask(withName: String, expirationHandler: @escaping () -> Void) -> Int { 1 }
}

class StopHost {
  var calls: [String] = []
  let audioPipelineLock = NSRecursiveLock()
  let audioStateLock = NSLock()
  var isClipRecording = true
  var recordingFile: Int?
  var recordingFileUrl: URL? = URL(fileURLWithPath: "/take.wav")
  var recordingConverter: Int?
  var recordingTargetFormat: Int?
  var clipStartedAtMs: Int64 = 0
  var clipStartedUptime: TimeInterval = ProcessInfo.processInfo.systemUptime - 1
  var clipWrittenFrames: Int64 = 16_000
  var clipTargetSampleRate: Double = 16_000
  static let minSpeechDurationMs: Double = 250
  var appGroupId = "group.test"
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
  func releaseWarmMic(reason: String) { calls.append("release") }
  func resumeOtherAudioKeepingMicWarm() { calls.append("resumeOtherAudio") }
  func setWarmMicState(isWarm: Bool) {}
  func startKeepAliveHeartbeat() {}
  func updateKeepAliveHeartbeat() {}
  func stopKeepAliveHeartbeat() {}
  func resetWarmMicIdleTimer() { calls.append("deadline \(Int(idleSeconds))") }
}

@main
struct NativeStopTests {
  static func main() {
    var failures = 0
    func expect(_ name: String, _ expected: [String], teardownFollows: Bool = false, _ setUp: (Recorder) -> Void) {
      let recorder = Recorder()
      setUp(recorder)
      recorder.stop(teardownFollows: teardownFollows)
      if recorder.calls != expected {
        failures += 1
        print("FAIL \(name): got \(recorder.calls), expected \(expected)")
      }
    }

    expect("right after releases before the file work", ["release", "rewriteFile"]) { $0.idleSeconds = 0 }
    expect("a time sets its deadline", ["deadline 60", "rewriteFile"]) { $0.idleSeconds = 60 }
    expect("a dead input releases", ["release", "rewriteFile"]) { $0.inputFlowing = false }
    expect("paused audio is given back", ["resumeOtherAudio", "rewriteFile"]) { $0.takePausedOtherAudio = true }
    expect("a teardown caller cleans up itself", ["rewriteFile"], teardownFollows: true) { $0.idleSeconds = 0 }

    if failures > 0 {
      print("\(failures) failure(s)")
      exit(1)
    }
    print("Native stop tests passed")
  }
}
