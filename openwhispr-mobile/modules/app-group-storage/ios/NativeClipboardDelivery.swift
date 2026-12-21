import Foundation

final class NativeClipboardDelivery {
  private let continuity = UUID().uuidString
  private static let ownerKey = "keyboard_recording_job_id"

  private func owns(_ takeID: String, defaults: UserDefaults) -> Bool {
    defaults.synchronize() && defaults.string(forKey: Self.ownerKey) == takeID
  }

  private func text(_ payload: Data, takeID: String) throws -> String {
    guard let object = try JSONSerialization.jsonObject(with: payload) as? [String: Any],
          object["id"] as? String == takeID,
          let text = object["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw TakeAuthority.AuthorityError.invalidState
    }
    return text
  }

  func copyInitial(authority: TakeAuthority, defaults: UserDefaults, takeID: String, version: String,
                   readChangeCount: () throws -> Int, write: (String) throws -> Void) throws {
    try copyInitial(authority: authority, takeID: takeID, version: version,
                    ownerIsCurrent: { self.owns(takeID, defaults: defaults) },
                    readChangeCount: readChangeCount, write: write)
  }

  func copyInitial(authority: TakeAuthority, takeID: String, version: String,
                   ownerIsCurrent: () -> Bool, readChangeCount: () throws -> Int,
                   write: (String) throws -> Void) throws {
    let baseline = try? readChangeCount()
    do {
      try authority.claimInitialCopy(takeID: takeID, version: version, ownerIsCurrent: ownerIsCurrent) { payload in
        try write(self.text(payload, takeID: takeID))
      }
    } catch {
      if let baseline, baseline >= 0 {
        let captured = TakeAuthority.PasteboardBaseline(changeCount: baseline, continuity: continuity)
        do {
          try authority.prepareDeferredCopy(takeID: takeID, version: version, baseline: captured, ownerIsCurrent: ownerIsCurrent)
        } catch {
          // The initial write may already have committed; its original error controls replay.
        }
      }
      throw error
    }
  }

  func prepareDeferred(authority: TakeAuthority, defaults: UserDefaults, takeID: String, version: String,
                       readChangeCount: () throws -> Int) throws {
    let count = try readChangeCount()
    let baseline = TakeAuthority.PasteboardBaseline(changeCount: count, continuity: continuity)
    try authority.prepareDeferredCopy(takeID: takeID, version: version, baseline: baseline, ownerIsCurrent: {
      self.owns(takeID, defaults: defaults)
    })
  }

  func copyDeferred(authority: TakeAuthority, defaults: UserDefaults, takeID: String, version: String,
                    readChangeCount: () throws -> Int, write: (String) throws -> Void) throws -> Bool {
    guard let winner = try authority.winner(takeID: takeID), winner.version == version,
          let payload = winner.payload else { throw TakeAuthority.AuthorityError.blocked }
    let text = try text(payload, takeID: takeID)
    return try authority.claimDeferredCopy(takeID: takeID, version: version, readBaseline: {
      guard self.owns(takeID, defaults: defaults) else { throw TakeAuthority.AuthorityError.blocked }
      return TakeAuthority.PasteboardBaseline(changeCount: try readChangeCount(), continuity: self.continuity)
    }) {
      try write(text)
    }
  }
}
