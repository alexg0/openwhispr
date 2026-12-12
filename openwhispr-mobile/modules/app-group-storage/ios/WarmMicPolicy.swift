import AVFAudio
import Foundation

/// How long the keyboard's warm mic stays open after a take, and how its session treats other
/// apps' audio. The values are what the Keyboard settings screen writes to the App Group
/// (src/lib/warmMicSettings.ts keeps the keys and choices in step).
struct WarmMicPolicy {
  static let micTimeKey = "warm_mic_seconds"
  static let bluetoothTimeKey = "warm_mic_bluetooth_seconds"
  static let pauseOtherAudioKey = "pause_other_audio"

  /// Zero closes the mic as soon as the take ends.
  static let micTimeChoices: [TimeInterval] = [0, 60, 300, 600, 1800]
  static let bluetoothTimeChoices: [TimeInterval] = [0, 30, 60, 300]
  static let sameAsMicTime = "same"

  let micSeconds: TimeInterval
  /// Nil keeps the mic time.
  let bluetoothSeconds: TimeInterval?
  let pausesOtherAudio: Bool

  init(micTime: String?, bluetoothTime: String?, pauseOtherAudio: String?) {
    micSeconds = Self.choice(micTime, in: Self.micTimeChoices) ?? 600
    bluetoothSeconds = bluetoothTime == Self.sameAsMicTime
      ? nil
      : Self.choice(bluetoothTime, in: Self.bluetoothTimeChoices) ?? 60
    pausesOtherAudio = pauseOtherAudio == "1"
  }

  init(defaults: UserDefaults?) {
    self.init(
      micTime: defaults?.string(forKey: Self.micTimeKey),
      bluetoothTime: defaults?.string(forKey: Self.bluetoothTimeKey),
      pauseOtherAudio: defaults?.string(forKey: Self.pauseOtherAudioKey)
    )
  }

  private static func choice(_ raw: String?, in choices: [TimeInterval]) -> TimeInterval? {
    guard let raw, let seconds = TimeInterval(raw), choices.contains(seconds) else { return nil }
    return seconds
  }

  func idleSeconds(afterBluetoothPlayback: Bool) -> TimeInterval {
    afterBluetoothPlayback ? bluetoothSeconds ?? micSeconds : micSeconds
  }

  /// An assistant instruction is marked by the keyboard's request until the app snapshots it
  /// into a job under the recording's id.
  static func isAssistantTake(
    jobId: String, request: String?, job: String?, nowMs: Double, freshMs: Double
  ) -> Bool {
    func object(_ raw: String?) -> [String: Any]? {
      raw?.data(using: .utf8)
        .flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    }
    if object(job)?["jobId"] as? String == jobId { return true }
    guard let atMs = (object(request)?["requestedAtMs"] as? NSNumber)?.doubleValue else {
      return false
    }
    return atMs <= nowMs && nowMs - atMs <= freshMs
  }

  /// Another app was playing to a Bluetooth output, where an open mic lowers its quality. Both
  /// inputs must be read before the take configures the session, which can move the route.
  static func isBluetoothPlayback(otherAudioPlaying: Bool, outputs: [AVAudioSession.Port]) -> Bool {
    let bluetooth: [AVAudioSession.Port] = [.bluetoothA2DP, .bluetoothLE, .bluetoothHFP]
    return otherAudioPlaying && outputs.contains { bluetooth.contains($0) }
  }

  // The warm mic keeps this session live for minutes after a take, so these
  // options decide how the user's music sounds all that time. Bluetooth HFP
  // alone (call mode) left AirPods muffled and mono while the mic was warm.
  // On iOS 26, AirPods that support high-quality recording record and play
  // at full bandwidth instead; iOS falls back to HFP for any headset that
  // doesn't, so its mic is still used. A2DP only reaches output-only devices
  // (speakers, car audio), since iOS prefers HFP on a device that has both.
  // Without mixing, activating the session pauses the other app's audio.
  static func captureOptions(mixesWithOthers: Bool) -> AVAudioSession.CategoryOptions {
    var options: AVAudioSession.CategoryOptions = [
      .defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP,
    ]
    if mixesWithOthers {
      options.insert(.mixWithOthers)
    }
    #if !targetEnvironment(macCatalyst)
    if #available(iOS 26.0, *) {
      options.insert(.bluetoothHighQualityRecording)
    }
    #endif
    return options
  }
}
