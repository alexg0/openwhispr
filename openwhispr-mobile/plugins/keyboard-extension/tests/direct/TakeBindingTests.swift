import Foundation

private final class DirectBindingProtocol: URLProtocol {
  static var starts = 0
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() { Self.starts += 1 }
  override func stopLoading() {}
}

extension DirectDictationTests {
  static func testTakeBinding() {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let configuration = URLSessionConfiguration.ephemeral
      configuration.protocolClasses = [DirectBindingProtocol.self]
      let session = URLSession(configuration: configuration)
      defer { session.invalidateAndCancel() }
      DirectBindingProtocol.starts = 0
      var authorized = false
      let binding = DirectTakeBinding(directory: folder, session: session, authorize: { _ in authorized }, deliver: { $0() })
      let store = DirectDictationStore(directory: folder.appendingPathComponent("direct-dictations"), now: { 1_795_005_600_000 })
      let document = UUID()
      let config = DirectDictationConfig.decode(validConfig)!
      let id = "1795005600000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
      let context = try DirectTakeContext.encode(config: config, tone: "formal", translationTarget: nil)
      try binding.capture.begin(takeID: id, context: context) {
        try store.begin(jobId: id, userId: "u1", documentID: document, tone: "formal", engine: "cloud",
                        translationTarget: nil, translationLabel: nil, takeTracked: true)
      }
      try binding.capture.started(takeID: id)
      try binding.capture.stopped(takeID: id)
      expect(DirectTakeContext.decodeConfig(try binding.context(id: id)!), config, "binding reads captured settings")
      let recordedAudio = store.audioURL(jobId: id)
      try Data("recorded audio".utf8).write(to: recordedAudio)
      try binding.retainAudio(id: id, url: recordedAudio)
      let reopened = TakeAuthority(journal: TakeJournal(directory: folder))
      expect(try reopened.retainedAudio(takeID: id), recordedAudio.absoluteString, "binding retains direct audio across reopening")
      let body = folder.appendingPathComponent("body")
      try Data("audio".utf8).write(to: body)
      let request = URLRequest(url: URL(string: "https://example.test/transcribe")!)
      let requestContext = DirectRequestContext(config: config, jobId: id, tone: "formal", cookie: "session",
                                                translationTarget: nil, translationLabel: nil)
      do {
        _ = try binding.upload(context: requestContext, request: request, body: body, transferID: "upload-1") { _, _ in }
        expect(false, true, "binding refuses an unauthorized upload")
      } catch TakeAuthority.AuthorityError.blocked {}
      expect(DirectBindingProtocol.starts, 0, "binding starts no unauthorized request")
      do {
        _ = try binding.send(context: requestContext, request: request) { _, _ in }
        expect(false, true, "binding refuses unauthorized cleanup and translation")
      } catch TakeAuthority.AuthorityError.blocked {}
      expect(DirectBindingProtocol.starts, 0, "binding starts no unauthorized cleanup or translation")

      let localID = "1795005601000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
      try binding.capture.begin(takeID: localID, context: context) {
        try store.begin(jobId: localID, userId: "u1", documentID: document, tone: "formal", engine: "parakeet-v2",
                        translationTarget: nil, translationLabel: nil, takeTracked: true)
      }
      try binding.capture.started(takeID: localID)
      try binding.capture.stopped(takeID: localID)
      try store.complete(jobId: localID, text: "A private note.", originalText: "a private note", cleanupApplied: nil,
                         translatedTo: nil, translationFailed: false, durationMs: 1200, preserveAudio: true)
      let winner = try binding.settle(record: store.record(jobId: localID)!, transferID: nil)!
      var inserted: [String] = []
      try binding.insert(id: localID, version: winner.version, owner: { true }) {
        expect($0.originalText, "a private note", "binding delivers the winner's original text")
        expect($0.tone, "formal", "binding delivers the winner's captured tone")
        inserted.append($0.text)
      }
      expect(inserted, ["A private note."], "binding delivers the native winner")
      do {
        try binding.insert(id: localID, version: winner.version, owner: { true }) { inserted.append($0.text) }
        expect(false, true, "binding refuses a duplicate insertion")
      } catch TakeAuthority.AuthorityError.blocked {}
      authorized = true
      try binding.authority.clear(verifiedActiveTakeID: nil)
      do {
        _ = try binding.upload(context: requestContext, request: request, body: body, transferID: "upload-2") { _, _ in }
        expect(false, true, "binding refuses an upload after Clear")
      } catch TakeAuthority.AuthorityError.blocked {}
      do {
        _ = try binding.send(context: requestContext, request: request) { _, _ in }
        expect(false, true, "binding refuses covered cleanup and translation")
      } catch TakeAuthority.AuthorityError.blocked {}
      expect(DirectBindingProtocol.starts, 0, "binding starts no covered request")

      // A recording removed from History is cancelled natively first: even an authorized caller then
      // cannot start the transfer, the cleanup or the translation for it (OPEN-72).
      let removedID = "1795005602000-58CB9D95-0418-43A8-8705-5884A1F3DBE0"
      try binding.capture.begin(takeID: removedID, context: context) {
        try store.begin(jobId: removedID, userId: "u1", documentID: document, tone: "formal", engine: "cloud",
                        translationTarget: nil, translationLabel: nil, takeTracked: true)
      }
      try binding.capture.started(takeID: removedID)
      try binding.capture.stopped(takeID: removedID)
      try binding.authority.cancel(takeID: removedID)
      let removedContext = DirectRequestContext(config: config, jobId: removedID, tone: "formal", cookie: "session",
                                                translationTarget: nil, translationLabel: nil)
      do {
        _ = try binding.upload(context: removedContext, request: request, body: body, transferID: "upload-3") { _, _ in }
        expect(false, true, "binding refuses an upload after the recording was removed")
      } catch {}
      do {
        _ = try binding.send(context: removedContext, request: request) { _, _ in }
        expect(false, true, "binding refuses cleanup and translation after the recording was removed")
      } catch {}
      expect(DirectBindingProtocol.starts, 0, "binding starts no request for a removed recording")
    } catch {
      expect(false, true, "native direct binding: \(error)")
    }
  }
}
