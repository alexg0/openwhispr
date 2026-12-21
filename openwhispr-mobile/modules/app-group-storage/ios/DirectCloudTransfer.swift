import Foundation

struct DirectCloudCompletion: Encodable {
  let status: Int
  let body: Data
  let errorDomain: String?
  let errorCode: Int?
}

final class DirectCloudTransfer {
  private let authority: TakeAuthority

  init(authority: TakeAuthority) {
    self.authority = authority
  }

  func admit(takeID: String, transferID: String, fused: Bool,
             authorize: () throws -> Bool, resume: () throws -> Void) throws {
    try authority.bindAttemptProvider(takeID: takeID, ordinal: 0, provider: .cloud)
    try authority.declareUnits(takeID: takeID, ordinal: 0, units: ["whole"])
    try authority.admit(takeID: takeID, ordinal: 0, transferID: transferID, unit: "whole",
                        purpose: fused ? .cloudFused : .cloudTranscribe,
                        authorize: authorize, resume: resume)
  }

  func retain(takeID: String, transferID: String, status: Int, body: Data, error: NSError?) throws {
    let completion = DirectCloudCompletion(status: status, body: body,
                                           errorDomain: error?.domain ?? (status == 0 ? "DirectTransport" : nil),
                                           errorCode: error?.code ?? (status == 0 ? 0 : nil))
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try authority.retainCompletion(takeID: takeID, ordinal: 0, transferID: transferID,
                                   completion: encoder.encode(completion))
  }
}

final class DirectCloudUpload {
  private let session: URLSession
  private let transfer: DirectCloudTransfer
  private let deliver: (@escaping () -> Void) -> Void

  init(session: URLSession, transfer: DirectCloudTransfer, deliver: @escaping (@escaping () -> Void) -> Void) {
    self.session = session
    self.transfer = transfer
    self.deliver = deliver
  }

  func upload(_ request: URLRequest, fromFile: URL, takeID: String, transferID: String, fused: Bool,
              authorize: () throws -> Bool, completion: @escaping (Int, Data) -> Void) throws -> URLSessionTask {
    let task = session.uploadTask(with: request, fromFile: fromFile) { data, response, error in
      let status = error == nil ? ((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
      let body = data ?? Data()
      do {
        try self.transfer.retain(takeID: takeID, transferID: transferID, status: status,
                                 body: body, error: error as NSError?)
        self.deliver { completion(status, body) }
      } catch {
        self.deliver { completion(0, Data()) }
      }
    }
    do {
      try transfer.admit(takeID: takeID, transferID: transferID, fused: fused, authorize: authorize) { task.resume() }
    } catch {
      task.cancel()
      throw error
    }
    return task
  }
}
