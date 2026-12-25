#if targetEnvironment(simulator) || SIMULATED_MICROPHONE_TESTS
import AVFAudio
import Foundation

/// The frames a simulated microphone plays: silence, except that each take hears a short lead-in
/// and then the staged speech once.
struct SimulatedMicrophoneFeed {
  /// 0.25 s at 16 kHz. Someone pressing the mic starts speaking a moment later, and voice
  /// activity detection can drop a first word that begins on the very first sample.
  static let leadInFrames = 4_000

  private var speech: [Float] = []
  // Negative during the lead-in; at or past speech.count once the speech has played.
  private var position = 0

  mutating func beginTake(speech: [Float]) {
    self.speech = speech
    position = -Self.leadInFrames
  }

  mutating func render(into frames: UnsafeMutableBufferPointer<Float>) {
    for index in frames.indices {
      frames[index] = position >= 0 && position < speech.count ? speech[position] : 0
      if position < speech.count {
        position += 1
      }
    }
  }
}

/// Speech for checking capture in the iOS Simulator, whose microphone is the Mac's own input.
/// `scripts/simulator.mjs speech` stages a WAV in the app's Library folder. While one is staged,
/// the warm mic taps this source in place of the input node, under a playback session, so neither
/// the app nor the simulator starts the Mac's input device. Device builds leave this file out.
final class SimulatedMicrophone {
  static let format = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!
  static let stagedSpeechName = "simulated-microphone.wav"

  static var stagedSpeechURL: URL {
    FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(stagedSpeechName)
  }

  static func isStaged(at speechURL: URL = stagedSpeechURL) -> Bool {
    FileManager.default.fileExists(atPath: speechURL.path)
  }

  let node: AVAudioSourceNode
  private let speechURL: URL
  private let state: FeedState

  // The render block holds only this box, so the node doesn't keep the microphone alive.
  private final class FeedState {
    let lock = NSLock()
    var feed = SimulatedMicrophoneFeed()
  }

  /// Attaches a source to `engine` when speech is staged at `speechURL`. It reaches the output
  /// through the main mixer at zero volume, so the engine runs on its output alone: the app keeps
  /// rendering in the background, as it does with a microphone, and plays nothing.
  static func attachIfStaged(
    to engine: AVAudioEngine,
    speechURL: URL = stagedSpeechURL
  ) -> SimulatedMicrophone? {
    guard isStaged(at: speechURL) else { return nil }
    let microphone = SimulatedMicrophone(speechURL: speechURL)
    engine.attach(microphone.node)
    engine.connect(microphone.node, to: engine.mainMixerNode, format: format)
    engine.mainMixerNode.outputVolume = 0
    return microphone
  }

  private init(speechURL: URL) {
    self.speechURL = speechURL
    let state = FeedState()
    self.state = state
    node = AVAudioSourceNode(format: Self.format) { isSilence, _, frameCount, bufferList in
      let buffers = UnsafeMutableAudioBufferListPointer(bufferList)
      guard let first = buffers.first, let data = first.mData else { return noErr }
      let frames = UnsafeMutableBufferPointer(
        start: data.assumingMemoryBound(to: Float.self), count: Int(frameCount))
      state.lock.lock()
      state.feed.render(into: frames)
      state.lock.unlock()
      isSilence.pointee = false
      return noErr
    }
  }

  /// Reads the staged speech again, so speech staged since the last take is the one heard, and
  /// plays it from the start. Returns the frames it holds, 0 when none is staged now.
  @discardableResult
  func beginTake() -> Int {
    let speech = Self.loadSpeech(from: speechURL) ?? []
    state.lock.lock()
    state.feed.beginTake(speech: speech)
    state.lock.unlock()
    return speech.count
  }

  /// The file's audio as 16 kHz mono samples, or nil when it can't be read.
  static func loadSpeech(from url: URL) -> [Float]? {
    guard let file = try? AVAudioFile(forReading: url),
      file.length > 0,
      let source = AVAudioPCMBuffer(
        pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
      (try? file.read(into: source)) != nil
    else { return nil }

    let samples: AVAudioPCMBuffer
    if file.processingFormat == format {
      samples = source
    } else {
      guard let converter = AVAudioConverter(from: file.processingFormat, to: format) else {
        return nil
      }
      // Without downmix a stereo file would give only its left channel.
      converter.downmix = true
      let ratio = format.sampleRate / file.processingFormat.sampleRate
      let capacity = AVAudioFrameCount(Double(source.frameLength) * ratio) + 1_024
      guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
        return nil
      }
      var supplied = false
      var error: NSError?
      let status = converter.convert(to: converted, error: &error) { _, inputStatus in
        if supplied {
          inputStatus.pointee = .endOfStream
          return nil
        }
        supplied = true
        inputStatus.pointee = .haveData
        return source
      }
      guard status != .error, error == nil else { return nil }
      samples = converted
    }
    guard let channel = samples.floatChannelData?[0] else { return nil }
    return Array(UnsafeBufferPointer(start: channel, count: Int(samples.frameLength)))
  }
}
#endif
