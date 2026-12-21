import Foundation
#if canImport(AppGroupStorage)
import AppGroupStorage
#endif

struct GuardedProviderRequest {
  let authority: TakeAuthority
  let takeID: String
  let ordinal: Int
  let transferID: String
  let unit: String
  let preserveOriginal: () throws -> Void

  func admit(_ resume: () -> Void) throws {
    try authority.admit(takeID: takeID, ordinal: ordinal, transferID: transferID, unit: unit, purpose: .providerTranscribe) {
      try preserveOriginal()
      resume()
    }
  }

  func retain(_ result: Result<ProviderTransportResponse, ProviderTransportError>) throws {
    try GuardedProviderCompletion.retain(result, authority: authority, takeID: takeID,
                                         ordinal: ordinal, transferID: transferID)
  }
}

struct GuardedProviderCompletion: Codable {
  let version: Int
  let status: Int?
  let body: String?
  let headers: [String: String]?
  let errorCode: String?
  // Set only when the transport classified a 400 or 422 as the server refusing the prompt field.
  let promptUnsupported: Bool?

  static func retain(_ result: Result<ProviderTransportResponse, ProviderTransportError>,
                     authority: TakeAuthority, takeID: String, ordinal: Int, transferID: String) throws {
    let completion: GuardedProviderCompletion
    switch result {
    case .success(let response):
      completion = GuardedProviderCompletion(version: 1, status: response.status, body: response.body,
                                             headers: response.headers, errorCode: nil,
                                             promptUnsupported: response.promptUnsupported ? true : nil)
    case .failure(let error):
      completion = GuardedProviderCompletion(version: 1, status: nil, body: nil, headers: nil, errorCode: error.code, promptUnsupported: nil)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try authority.retainCompletion(takeID: takeID, ordinal: ordinal, transferID: transferID,
                                   completion: encoder.encode(completion))
  }
}
