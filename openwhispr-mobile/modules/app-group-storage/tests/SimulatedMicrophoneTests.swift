import AVFAudio
import Foundation

// Intent, from the request for simulator validation: a simulator take hears staged speech in
// place of the Mac's microphone, from the start of each take, and plays nothing aloud.
var failures = 0

func expect<T: Equatable>(_ actual: T, _ expected: T, _ name: String) {
  if actual != expected {
    failures += 1
    print("FAIL \(name): got \(actual), expected \(expected)")
  }
}

/// Compares sample runs and names the first sample that differs, instead of printing thousands.
func expectSamples(_ actual: [Float], _ expected: [Float], _ name: String) {
  if actual.count != expected.count {
    failures += 1
    print("FAIL \(name): got \(actual.count) samples, expected \(expected.count)")
  } else if let index = actual.indices.first(where: { actual[$0] != expected[$0] }) {
    failures += 1
    print("FAIL \(name): sample \(index) is \(actual[index]), expected \(expected[index])")
  }
}

func check(_ condition: Bool, _ name: String) {
  if !condition {
    failures += 1
    print("FAIL \(name)")
  }
}

func rendered(_ feed: inout SimulatedMicrophoneFeed, frames: Int) -> [Float] {
  var out = [Float](repeating: -1, count: frames)
  out.withUnsafeMutableBufferPointer { feed.render(into: $0) }
  return out
}

func rms(_ samples: ArraySlice<Float>) -> Float {
  guard !samples.isEmpty else { return 0 }
  return (samples.reduce(0) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
}

/// Writes one second of a 440 Hz tone as 16-bit PCM, `toneChannel` carrying it and any other
/// channel silent.
func writeTone(to url: URL, sampleRate: Double, channels: AVAudioChannelCount, toneChannel: Int) throws {
  let settings: [String: Any] = [
    AVFormatIDKey: Int(kAudioFormatLinearPCM),
    AVSampleRateKey: sampleRate,
    AVNumberOfChannelsKey: Int(channels),
    AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false,
    AVLinearPCMIsBigEndianKey: false,
  ]
  let file = try AVAudioFile(forWriting: url, settings: settings)
  let frames = AVAudioFrameCount(sampleRate)
  let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames)!
  buffer.frameLength = frames
  for channel in 0..<Int(channels) {
    let data = buffer.floatChannelData![channel]
    for frame in 0..<Int(frames) {
      data[frame] = channel == toneChannel ? 0.5 * sin(2 * .pi * 440 * Float(frame) / Float(sampleRate)) : 0
    }
  }
  try file.write(from: buffer)
}

func feedTests() {
  var feed = SimulatedMicrophoneFeed()
  expectSamples(rendered(&feed, frames: 8), [Float](repeating: 0, count: 8), "silent before any take")

  let speech: [Float] = [0.1, 0.2, 0.3]
  let lead = SimulatedMicrophoneFeed.leadInFrames
  feed.beginTake(speech: speech)
  let take = rendered(&feed, frames: lead + 5)
  expectSamples(Array(take[0..<lead]), [Float](repeating: 0, count: lead), "lead-in is silent")
  expectSamples(Array(take[lead...]), [0.1, 0.2, 0.3, 0, 0], "speech once, then silence")
  expectSamples(rendered(&feed, frames: 4), [0, 0, 0, 0], "speech plays once per take")

  feed.beginTake(speech: [0.4, 0.5])
  let next = rendered(&feed, frames: lead + 3)
  expectSamples(Array(next[lead...]), [0.4, 0.5, 0], "the next take hears its own speech from the start")

  var split = SimulatedMicrophoneFeed()
  split.beginTake(speech: speech)
  let first = rendered(&split, frames: lead + 1)
  let rest = rendered(&split, frames: 3)
  expect(first.last!, 0.1, "first render ends on the first sample")
  expectSamples(rest, [0.2, 0.3, 0], "a take split across renders continues where it stopped")
}

func loadTests(in folder: URL) throws {
  let mono = folder.appendingPathComponent("mono-16k.wav")
  try writeTone(to: mono, sampleRate: 16_000, channels: 1, toneChannel: 0)
  let monoSpeech = SimulatedMicrophone.loadSpeech(from: mono) ?? []
  expect(monoSpeech.count, 16_000, "a 16 kHz mono second loads as 16,000 frames")
  check(rms(monoSpeech[...]) > 0.3, "a 16 kHz mono tone keeps its level")

  let stereo = folder.appendingPathComponent("stereo-44k-right.wav")
  try writeTone(to: stereo, sampleRate: 44_100, channels: 2, toneChannel: 1)
  let stereoSpeech = SimulatedMicrophone.loadSpeech(from: stereo) ?? []
  check(abs(stereoSpeech.count - 16_000) <= 64, "a 44.1 kHz second loads as about 16,000 frames, got \(stereoSpeech.count)")
  check(rms(stereoSpeech[1_000..<15_000]) > 0.1, "a stereo file's right channel is heard")

  let notAudio = folder.appendingPathComponent("not-audio.wav")
  try Data("not a wave file".utf8).write(to: notAudio)
  check(SimulatedMicrophone.loadSpeech(from: notAudio) == nil, "a file that isn't audio loads as nothing")
}

func engineTests(in folder: URL) throws {
  let missing = folder.appendingPathComponent("nothing-staged.wav")
  check(SimulatedMicrophone.attachIfStaged(to: AVAudioEngine(), speechURL: missing) == nil,
    "no microphone is attached while nothing is staged")

  let staged = folder.appendingPathComponent("staged.wav")
  try writeTone(to: staged, sampleRate: 16_000, channels: 1, toneChannel: 0)
  let speech = SimulatedMicrophone.loadSpeech(from: staged)!

  // Offline rendering pulls the engine here, with no audio device.
  let engine = AVAudioEngine()
  let renderFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!
  try engine.enableManualRenderingMode(.offline, format: renderFormat, maximumFrameCount: 1_024)
  guard let microphone = SimulatedMicrophone.attachIfStaged(to: engine, speechURL: staged) else {
    failures += 1
    print("FAIL a staged file attaches a microphone")
    return
  }

  let lock = NSLock()
  var tapped: [Float] = []
  let lead = SimulatedMicrophoneFeed.leadInFrames
  let wanted = lead + speech.count
  let enough = DispatchSemaphore(value: 0)
  microphone.node.installTap(onBus: 0, bufferSize: 1_024, format: SimulatedMicrophone.format) { buffer, _ in
    let samples = UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
    lock.lock()
    let wasShort = tapped.count < wanted
    tapped.append(contentsOf: samples)
    let isEnough = tapped.count >= wanted
    lock.unlock()
    if wasShort && isEnough { enough.signal() }
  }
  try engine.start()
  expect(microphone.beginTake(), speech.count, "a take loads the staged speech")

  let output = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 1_024)!
  var outputPeak: Float = 0
  // The tap delivers behind the render, so the engine renders a second past the speech.
  let renderFrames = Int(Double(wanted) * 3) + 48_000
  var renderedFrames = 0
  while renderedFrames < renderFrames {
    let status = try engine.renderOffline(1_024, to: output)
    expect(status, .success, "offline render")
    for channel in 0..<Int(output.format.channelCount) {
      let data = output.floatChannelData![channel]
      for frame in 0..<Int(output.frameLength) { outputPeak = max(outputPeak, abs(data[frame])) }
    }
    renderedFrames += Int(output.frameLength)
  }
  let delivered = enough.wait(timeout: .now() + 10) == .success
  engine.stop()
  check(delivered, "the tap receives the lead-in and the speech")
  expect(outputPeak, 0, "the engine's output stays silent")

  lock.lock()
  let heard = Array(tapped.prefix(wanted))
  lock.unlock()
  if delivered {
    expectSamples(Array(heard[0..<lead]), [Float](repeating: 0, count: lead), "the tap hears the lead-in")
    expectSamples(Array(heard[lead...]), speech, "the tap hears the staged speech sample for sample")
  }
}

@main
struct SimulatedMicrophoneTests {
  static func main() throws {
    let folder = FileManager.default.temporaryDirectory
      .appendingPathComponent("simulated-microphone-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }

    feedTests()
    try loadTests(in: folder)
    try engineTests(in: folder)

    if failures > 0 {
      print("\(failures) simulated microphone check(s) failed")
      exit(1)
    }
    print("Simulated microphone tests passed")
  }
}
