import Foundation

extension DirectCaptureAdmission: DirectTakeCaptureAuthority {}

final class DirectTakeBinding {
  let authority: TakeAuthority
  let capture: DirectCaptureAdmission
  private let outbox: URL
  private let uploader: DirectCloudUpload
  private let session: URLSession
  private let deliver: (@escaping () -> Void) -> Void
  private let authorize: (DirectRequestContext) throws -> Bool

  init(directory: URL, session: URLSession, authorize: @escaping (DirectRequestContext) throws -> Bool,
       deliver: @escaping (@escaping () -> Void) -> Void) {
    authority = TakeAuthority(journal: TakeJournal(directory: directory))
    outbox = directory.appendingPathComponent(DirectDictationStore.folderName, isDirectory: true)
    capture = DirectCaptureAdmission(authority: authority,
      lease: DirectCaptureLease(directory: directory, journal: TakeJournal(directory: directory)))
    uploader = DirectCloudUpload(session: session, transfer: DirectCloudTransfer(authority: authority), deliver: deliver)
    self.session = session
    self.deliver = deliver
    self.authorize = authorize
  }

  func upload(context: DirectRequestContext, request: URLRequest, body: URL, transferID: String,
              completion: @escaping (Int, Data) -> Void) throws -> URLSessionTask {
    let fused = DirectDictationRequests.transcribeFields(context).contains { $0.name == "cleanup" }
    return try uploader.upload(request, fromFile: body, takeID: context.jobId, transferID: transferID, fused: fused,
                               authorize: { try self.authorize(context) }, completion: completion)
  }

  func send(context: DirectRequestContext, request: URLRequest,
            completion: @escaping (Int, Data) -> Void) throws -> URLSessionTask {
    let task = session.dataTask(with: request) { data, response, error in
      let status = error == nil ? ((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
      let body = data ?? Data()
      self.deliver { completion(status, body) }
    }
    do {
      try authority.writeDirectOutbox(takeID: context.jobId) {
        guard try self.authorize(context) else { throw TakeAuthority.AuthorityError.blocked }
        task.resume()
      }
    } catch {
      task.cancel()
      throw error
    }
    return task
  }

  func retainAudio(id: String, url: URL) throws {
    let expected = outbox.appendingPathComponent("\(id).m4a").standardizedFileURL
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowed.contains($0) }),
          url.isFileURL, url.standardizedFileURL == expected else { throw TakeAuthority.AuthorityError.invalidState }
    try authority.retainAudio(takeID: id, uri: expected.absoluteString) {
      guard FileManager.default.fileExists(atPath: expected.path) else { throw CocoaError(.fileNoSuchFile) }
    }
  }

  func context(id: String) throws -> Data? { try authority.context(takeID: id) }

  func settle(record: DirectDictationRecord, transferID: String?) throws -> DirectWinnerRef? {
    let winner = try DirectHistoryWinner.commit(record, authority: authority, transferIDs: transferID.map { [$0] } ?? [])
    return winner.map { DirectWinnerRef(ordinal: $0.ordinal, version: $0.version) }
  }

  func silence(id: String, local: Bool) throws -> DirectWinnerRef? {
    let winner = try DirectHistoryWinner.silence(takeID: id, local: local, authority: authority)
    return winner.map { DirectWinnerRef(ordinal: $0.ordinal, version: $0.version) }
  }

  func insert(id: String, version: String, owner: () throws -> Bool,
              insert: (DirectInsertion) throws -> Void) throws {
    try DirectHistoryWinner.deliver(takeID: id, version: version, authority: authority, ownerIsCurrent: owner) {
      text, original, tone, localOnly in
      try insert(DirectInsertion(text: text, originalText: original, tone: tone, localOnly: localOnly))
    }
  }
}
