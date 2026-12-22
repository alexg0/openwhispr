// Darwin requests can arrive before JS restores local preferences. Keep only
// the latest original job, and never revive one stopped or replaced while waiting.
struct KeyboardRecordingStartupGate {
  private(set) var pendingJobId: String?

  mutating func requestStart(
    jobId: String, isReady: Bool, stopRequested: Bool = false, cancelled: Bool = false
  ) -> Bool {
    if stopRequested || cancelled {
      pendingJobId = nil
      return false
    }
    pendingJobId = isReady ? nil : jobId
    return isReady
  }

  mutating func release(currentJobId: String?, stopRequested: Bool, cancelled: Bool) -> Bool {
    defer { pendingJobId = nil }
    guard let pendingJobId else { return false }
    return pendingJobId == currentJobId && !stopRequested && !cancelled
  }

  mutating func reset() {
    pendingJobId = nil
  }
}

// Any app can post the startRecording Darwin name, so a post is honoured only
// for a start request the keyboard or hotkey stamped in the App Group (which
// other apps can't write) just before posting. Each stamp starts one recording.
enum DarwinStartRequest {
  static let maxAgeMs: Int64 = 10_000
  // Tolerate minor backward wall-clock adjustments (NTP) without accepting arbitrary future stamps.
  static let maxFutureSkewMs: Int64 = 1_000
  // How long the start observer keeps looking for a stamp that hasn't reached
  // the app's process yet: about 1 s, well inside the hotkey (2.0 s) and
  // keyboard (2.4 s) waits before they fall back.
  static let recheckIntervalMs = 100
  static let maxRechecks = 10

  static func isFresh(
    stampMs: String?,
    nowMs: Int64,
    maxAgeMs: Int64 = DarwinStartRequest.maxAgeMs,
    maxFutureSkewMs: Int64 = DarwinStartRequest.maxFutureSkewMs
  ) -> Bool {
    guard let stampMs, let requestedAtMs = Int64(stampMs) else { return false }
    let (ageMs, overflow) = nowMs.subtractingReportingOverflow(requestedAtMs)
    if overflow { return false }
    return ageMs >= -maxFutureSkewMs && ageMs <= maxAgeMs
  }
}

enum DarwinStopRequestOutcome: Equatable {
  case none
  case stop
  case waitingForStamp
  case stale
}

// Any app can post stopRecording, so a recording stops only when the App Group
// holds a stop request stamped at or after the clip began. If the flag arrives
// before its timestamp finishes propagating across cfprefsd, wait rather than
// deleting the request.
//
// The keyboard's Stop also names the take it showed, as "<stop stamp>:<take id>"
// in keyboard_stop_requested_take, so it never stops a newer take that started
// between two of its polls. The binding counts only beside the stop stamp it was
// written with: Cancel, the hotkey and the app write stops without a take and
// leave an earlier binding in place, which must not hold their stop back.
enum DarwinStopRequest {
  static func evaluate(
    stopRequested: String?, stopRequestedAtMs: String?, clipStartedAtMs: Int64,
    stopRequestedTake: String? = nil, clipTakeID: String? = nil
  ) -> DarwinStopRequestOutcome {
    guard stopRequested == "1" else { return .none }
    guard let stopRequestedAtMs, let requestedAtMs = Int64(stopRequestedAtMs), requestedAtMs > 0
    else {
      return .waitingForStamp
    }
    if let named = takeNamed(by: stopRequestedTake, stopRequestedAtMs: stopRequestedAtMs),
       let clipTakeID, named != clipTakeID {
      return .stale
    }
    return requestedAtMs >= clipStartedAtMs ? .stop : .stale
  }

  private static func takeNamed(by binding: String?, stopRequestedAtMs: String) -> String? {
    guard let binding, let separator = binding.firstIndex(of: ":"),
          binding[..<separator] == stopRequestedAtMs else { return nil }
    let takeID = binding[binding.index(after: separator)...]
    return takeID.isEmpty ? nil : String(takeID)
  }
}

enum RecordingStopOutcome: Equatable {
  case transcribe
  case cancelledBeforeSpeech(releaseWarmMic: Bool)
  case interruptedBeforeSpeech
  case stalledZeroFrames
}

// Decides whether a finished clip should transcribe or be discarded before speech,
// tearing down a stalled 0-frame pipeline without surfacing a spurious error on user cancel.
enum RecordingStopPolicy {
  static func evaluate(
    isAudioInterruption: Bool,
    cancelRequested: Bool,
    writtenFrames: Int64,
    capturedAudioMs: Double,
    durationMs: Int64,
    minSpeechDurationMs: Double
  ) -> RecordingStopOutcome {
    let interruptedBeforeSpeech =
      isAudioInterruption && (writtenFrames == 0 || capturedAudioMs < minSpeechDurationMs)
    let stalledZeroCapture =
      !isAudioInterruption && writtenFrames == 0 && durationMs >= Int64(minSpeechDurationMs)
    if interruptedBeforeSpeech || stalledZeroCapture {
      if cancelRequested {
        return .cancelledBeforeSpeech(releaseWarmMic: stalledZeroCapture)
      }
      return stalledZeroCapture ? .stalledZeroFrames : .interruptedBeforeSpeech
    }
    return .transcribe
  }
}
