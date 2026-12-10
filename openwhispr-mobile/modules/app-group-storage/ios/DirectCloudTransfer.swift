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

  func admit(takeID: String, transferID: String, fused: Bool, resume: () throws -> Void) throws {
    try authority.bindAttemptProvider(takeID: takeID, ordinal: 0, provider: .cloud)
    try authority.declareUnits(takeID: takeID, ordinal: 0, units: ["whole"])
    try authority.admit(takeID: takeID, ordinal: 0, transferID: transferID, unit: "whole",
                        purpose: fused ? .cloudFused : .cloudTranscribe, resume: resume)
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
