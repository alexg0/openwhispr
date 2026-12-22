import Foundation

extension DirectDictationTests {
  static func testRawTone() {
    let fields = fieldList(makeConfig(), tone: "raw")
    expect(fields.contains("cleanup=full"), false, "Raw tone does not request fused cleanup")
    expect(fields.contains("tone=raw"), false, "Raw is not sent as a styled tone")
    let h = Harness()
    defer { h.cleanup() }
    h.tone = "raw"
    h.record()
    h.dictation.confirm()
    h.transport.uploads.first?.complete(200, #"{"text":"the meeting starts at noon","cleanupApplied":false}"#)
    expect(h.texts, ["the meeting starts at noon"], "Raw tone inserts the transcribed text")
    expect(h.transport.sends.count, 0, "Raw tone does not send a separate cleanup request")
    expect(h.store.record(jobId: "job-1")?.oneStepCleanupRequested, false, "Raw tone: record says one-step cleanup was not asked for")
  }
}
