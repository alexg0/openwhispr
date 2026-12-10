import Foundation

@main
struct LegacyAudioOwnershipTests {
  static func main() throws {
    let uri = "file:///old-container/Library/Caches/transcript-audio/1700000000000-abc.m4a"
    let currentURI = "file:///new-container/Library/Caches/transcript-audio/1700000000000-abc.m4a"
    let id = "1700000000000-abc"
    let retry = "1700000000000-abc-retry-1700000001234"
    let references = [LegacyAudioReference(id: id, uri: uri, unsettled: false, retryableHistory: false)]
    let sameOwner = try LegacyAudioOwnership.verify(owner: id, uri: currentURI, references: references)
    precondition(sameOwner == [id])
    let retryReference = LegacyAudioReference(id: retry, uri: uri, unsettled: false, retryableHistory: false)
    let retryOwners = try LegacyAudioOwnership.verify(owner: id, uri: currentURI, references: references + [retryReference])
    precondition(retryOwners == [id, retry])
    for bad in [LegacyAudioReference(id: "another-job", uri: uri, unsettled: false, retryableHistory: false),
                LegacyAudioReference(id: retry, uri: uri, unsettled: true, retryableHistory: false),
                LegacyAudioReference(id: retry, uri: uri, unsettled: false, retryableHistory: true)] {
      do {
        _ = try LegacyAudioOwnership.verify(owner: id, uri: currentURI, references: references + [bad])
        preconditionFailure("An unsafe shared recording passed its ownership proof")
      } catch is LegacyAudioOwnership.ProofError {}
    }
    do {
      _ = try LegacyAudioOwnership.verify(owner: id, uri: currentURI, references: [LegacyAudioReference(id: id, uri: "not a file", unsettled: false, retryableHistory: false)])
      preconditionFailure("An unreadable recording reference passed its ownership proof")
    } catch LegacyAudioOwnership.ProofError.unreadable {}
    print("Legacy recording ownership detects cross-ID and active Retry references")
  }
}
