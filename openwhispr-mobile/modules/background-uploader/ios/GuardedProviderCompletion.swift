import Foundation
#if canImport(AppGroupStorage)
import AppGroupStorage
#endif

struct GuardedProviderCompletion: Codable {
  let version: Int
  let status: Int?
  let body: String?
  let headers: [String: String]?
  let errorCode: String?

  static func retain(_ result: Result<ProviderTransportResponse, ProviderTransportError>,
                     authority: TakeAuthority, takeID: String, ordinal: Int, transferID: String) throws {
    let completion: GuardedProviderCompletion
    switch result {
    case .success(let response):
      completion = GuardedProviderCompletion(version: 1, status: response.status, body: response.body,
                                             headers: response.headers, errorCode: nil)
    case .failure(let error):
      completion = GuardedProviderCompletion(version: 1, status: nil, body: nil, headers: nil, errorCode: error.code)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try authority.retainCompletion(takeID: takeID, ordinal: ordinal, transferID: transferID,
                                   completion: encoder.encode(completion))
  }
}
