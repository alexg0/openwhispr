import AVFAudio
import Foundation

// Intent, from the request for these settings: the mic stays open 10 minutes by default, or the
// chosen time; a take started while music played to a Bluetooth output uses the shorter
// Bluetooth time instead; pausing other audio is off unless chosen.
var failures = 0

func expect<T: Equatable>(_ actual: T, _ expected: T, _ name: String) {
  if actual != expected {
    failures += 1
    print("FAIL \(name): got \(actual), expected \(expected)")
  }
}

func policy(_ mic: String?, _ bluetooth: String?, _ pause: String? = nil) -> WarmMicPolicy {
  WarmMicPolicy(micTime: mic, bluetoothTime: bluetooth, pauseOtherAudio: pause)
}

@main
struct WarmMicPolicyTests {
  static func main() {
    let untouched = policy(nil, nil)
    expect(untouched.idleSeconds(afterBluetoothPlayback: false), 600, "default mic time")
    expect(untouched.idleSeconds(afterBluetoothPlayback: true), 60, "default Bluetooth time")
    expect(untouched.pausesOtherAudio, false, "pause is off by default")

    expect(policy("0", nil).idleSeconds(afterBluetoothPlayback: false), 0, "right after")
    expect(policy("60", nil).idleSeconds(afterBluetoothPlayback: false), 60, "1 minute")
    expect(policy("300", nil).idleSeconds(afterBluetoothPlayback: false), 300, "5 minutes")
    expect(policy("1800", nil).idleSeconds(afterBluetoothPlayback: false), 1800, "30 minutes")
    expect(policy("1800", "0").idleSeconds(afterBluetoothPlayback: true), 0, "Bluetooth right after")
    expect(policy("1800", "30").idleSeconds(afterBluetoothPlayback: true), 30, "Bluetooth 30 s")
    expect(policy("1800", "300").idleSeconds(afterBluetoothPlayback: true), 300, "Bluetooth 5 min")
    expect(policy("1800", "30").idleSeconds(afterBluetoothPlayback: false), 1800, "no playback")
    expect(policy("1800", "same").idleSeconds(afterBluetoothPlayback: true), 1800, "same as mic")
    expect(policy("7", "x").idleSeconds(afterBluetoothPlayback: false), 600, "unknown mic value")
    expect(policy("7", "x").idleSeconds(afterBluetoothPlayback: true), 60, "unknown Bluetooth value")
    expect(policy(nil, nil, "1").pausesOtherAudio, true, "pause on")
    expect(policy(nil, nil, "0").pausesOtherAudio, false, "pause off")

    for port: AVAudioSession.Port in [.bluetoothA2DP, .bluetoothLE, .bluetoothHFP] {
      expect(
        WarmMicPolicy.isBluetoothPlayback(otherAudioPlaying: true, outputs: [port]), true,
        "music to \(port.rawValue)")
      expect(
        WarmMicPolicy.isBluetoothPlayback(otherAudioPlaying: false, outputs: [port]), false,
        "silent \(port.rawValue)")
    }
    for port: AVAudioSession.Port in [.builtInSpeaker, .headphones, .carAudio] {
      expect(
        WarmMicPolicy.isBluetoothPlayback(otherAudioPlaying: true, outputs: [port]), false,
        "music to \(port.rawValue)")
    }
    expect(
      WarmMicPolicy.isBluetoothPlayback(
        otherAudioPlaying: true, outputs: [.builtInSpeaker, .bluetoothA2DP]),
      true, "Bluetooth among several outputs")

    // The new choices are about keyboard dictation; an assistant instruction is told apart by
    // the keyboard's request, or by the job the app made of it.
    func assistant(_ request: String?, _ job: String?) -> Bool {
      WarmMicPolicy.isAssistantTake(
        jobId: "take-2", request: request, job: job, nowMs: 100_000, freshMs: 15_000)
    }
    expect(assistant(#"{"kind":"compose","requestedAtMs":99000}"#, nil), true, "pending request")
    expect(assistant(nil, #"{"jobId":"take-2"}"#), true, "snapshotted job")
    expect(assistant(nil, nil), false, "dictation")
    expect(assistant(nil, #"{"jobId":"take-1"}"#), false, "an earlier take's job")
    expect(assistant(#"{"requestedAtMs":1000}"#, nil), false, "an abandoned request")

    let mixing = WarmMicPolicy.captureOptions(mixesWithOthers: true)
    let pausing = WarmMicPolicy.captureOptions(mixesWithOthers: false)
    expect(mixing.contains(.mixWithOthers), true, "mixing session")
    expect(pausing.contains(.mixWithOthers), false, "pausing session")
    for options in [mixing, pausing] {
      expect(options.contains(.allowBluetoothHFP), true, "keeps the Bluetooth mic")
      expect(options.contains(.allowBluetoothA2DP), true, "keeps A2DP output")
      expect(options.contains(.defaultToSpeaker), true, "keeps the speaker default")
      expect(options.contains(.duckOthers), false, "never ducks")
    }

    if failures > 0 {
      print("\(failures) failure(s)")
      exit(1)
    }
    print("Warm mic policy tests passed")
  }
}
