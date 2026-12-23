import Foundation

/// Owns the ordered identities used by the iOS take journal.
public final class TakeAuthority {
  enum AuthorityError: Error {
    case invalidState
    case unknownTake
    case unknownAttempt
    case blocked
    case duplicateTransfer
  }

  enum AttemptState: String, Codable {
    case pending
    case failed
    case success
    case silence
  }

  public enum AttemptProvider: String, Codable { case local, byok, cloud }
  public enum TransferPurpose: String, Codable { case cloudTranscribe, cloudFused, providerTranscribe }
  public enum LegacyMigration: Equatable { case absent, imported, existing, blocked }

  public enum Verdict: Equatable {
    case failure
    case success(Data)
    case silence
  }

  struct Transfer: Codable, Equatable {
    let id: String
    let unit: String
    var manifest: Int? = nil
    var purpose: TransferPurpose? = nil
    var completion: Data? = nil
  }

  struct Attempt: Codable, Equatable {
    let ordinal: Int
    var state: AttemptState
    var transfers: [Transfer]
    var verdictPayload: Data? = nil
    var provider: AttemptProvider? = nil
    var context: Data? = nil
    var expectedUnits: [String]? = nil
    var previousManifests: [[String]]? = nil
    var previousFallbackTransfers: [String]? = nil
    var automaticContinuation: Bool? = nil
  }

  struct Take: Codable, Equatable {
    let id: String
    let birth: Int64
    var context: Data? = nil
    var retainedAudio: String? = nil
    var retainedSourceAudio: String? = nil
    var directOutbox: Bool? = nil
    var cancelled: Bool
    var captureAdmitted: Bool? = nil
    var capturePublished: Bool? = nil
    var legacyMigrated: Bool? = nil
    var legacyUnattributed: Bool? = nil
    var erasurePending: Bool? = nil
    var audioErasureIntent: AudioErasureIntent? = nil
    var attempts: [Attempt]
    var winnerOrdinal: Int? = nil
    var winnerVersion: String? = nil
    var historyAcknowledged: Bool = false
    var initialDeliveryClaimed: Bool? = nil
    var initialCopyClaimed: Bool? = nil
    var deferredCopy: DeferredCopy? = nil
  }

  struct AudioErasureIntent: Codable, Equatable {
    let uri: String
    let source: String?
    let historyRevision: String
    let referenceIDs: [String]
  }

  struct DeferredCopy: Codable, Equatable {
    let winnerVersion: String
    let changeCount: Int
    let continuity: String
    var claimed: Bool
  }

  struct State: Codable, Equatable {
    let version: Int
    var nextBirth: Int64
    var takes: [Take]
    var clearThrough: Int64? = nil
    var clearExemption: String? = nil
    var legacyMarkers: TakeJournal.LegacyMarkers? = nil

    func covers(_ take: Take) -> Bool {
      take.birth <= (clearThrough ?? 0) && take.id != clearExemption
    }

    func ownsLatestCopy(_ take: Take) -> Bool {
      take.legacyMigrated != true && !takes.contains { $0.legacyMigrated != true && $0.birth > take.birth }
    }

    static let empty = State(version: 1, nextBirth: 1, takes: [])

    func validate() throws {
      guard version == 1, nextBirth > 0, (clearThrough ?? 0) >= 0,
            (clearThrough ?? 0) < nextBirth,
            clearExemption == nil || takes.contains(where: { $0.id == clearExemption && $0.birth <= (clearThrough ?? 0) }),
            Set(takes.map(\.id)).count == takes.count,
            Set(takes.map(\.birth)).count == takes.count else { throw AuthorityError.invalidState }
      var transferIDs = Set<String>()
      var audioOwners: [String: String] = [:]
      for take in takes {
        for raw in [take.retainedAudio, take.retainedSourceAudio].compactMap({ $0 }) {
          guard let url = URL(string: raw), url.isFileURL else { throw AuthorityError.invalidState }
          let directory = url.deletingLastPathComponent().lastPathComponent
          guard directory == "transcript-audio" || directory == "direct-dictations" else { continue }
          let key = "\(directory.lowercased())/\(url.lastPathComponent.lowercased())"
          if let owner = audioOwners[key], owner != take.id { throw AuthorityError.invalidState }
          audioOwners[key] = take.id
        }
        guard !take.id.isEmpty, take.birth > 0, take.birth < nextBirth,
              take.context?.isEmpty != true, !take.attempts.isEmpty,
              take.legacyUnattributed != true || (take.legacyMigrated == true && take.directOutbox != true),
              take.erasurePending != true || take.cancelled || covers(take) else { throw AuthorityError.invalidState }
        if let intent = take.audioErasureIntent {
          guard !intent.uri.isEmpty, !intent.historyRevision.isEmpty,
                intent.referenceIDs.allSatisfy({ !$0.isEmpty }),
                Set(intent.referenceIDs).count == intent.referenceIDs.count,
                take.retainedAudio == intent.uri, take.retainedSourceAudio == intent.source,
                take.cancelled || covers(take) || take.historyAcknowledged ||
                  take.winnerOrdinal.map({ take.attempts.indices.contains($0) && take.attempts[$0].state == .silence }) == true else { throw AuthorityError.invalidState }
        }
        let eligible = take.attempts.firstIndex(where: { $0.state != .failed })
        let expectedWinner = eligible.flatMap { index in
          [.success, .silence].contains(take.attempts[index].state) ? index : nil
        }
        guard take.winnerOrdinal == expectedWinner,
              (take.winnerOrdinal != nil) == (take.winnerVersion?.isEmpty == false),
              !take.historyAcknowledged || take.winnerOrdinal != nil else { throw AuthorityError.invalidState }
        if take.initialDeliveryClaimed == true {
          guard take.legacyMigrated != true, take.winnerOrdinal.map({ take.attempts[$0].state == .success && TakeAuthority.mayDeliverInitially(take, $0) }) == true
          else { throw AuthorityError.invalidState }
        }
        if take.initialCopyClaimed == true {
          guard take.legacyMigrated != true, take.deferredCopy == nil,
                take.winnerOrdinal.map({ take.attempts[$0].state == .success && TakeAuthority.mayDeliverInitially(take, $0) }) == true else { throw AuthorityError.invalidState }
        }
        if let copy = take.deferredCopy {
          guard take.legacyMigrated != true, copy.winnerVersion == take.winnerVersion, copy.changeCount >= 0,
                !copy.continuity.isEmpty,
                take.winnerOrdinal.map({ take.attempts[$0].state == .success && TakeAuthority.mayDeliverInitially(take, $0) }) == true else { throw AuthorityError.invalidState }
        }
        for (index, attempt) in take.attempts.enumerated() {
          guard attempt.ordinal == index, attempt.context?.isEmpty != true,
                (attempt.state == .success) == (attempt.verdictPayload?.isEmpty == false) else {
            throw AuthorityError.invalidState
          }
          let previousManifests = attempt.previousManifests ?? []
          guard attempt.expectedUnits != nil || (previousManifests.isEmpty && attempt.transfers.isEmpty),
                attempt.previousFallbackTransfers == nil || attempt.previousFallbackTransfers?.count == previousManifests.count else {
            throw AuthorityError.invalidState
          }
          let manifests = previousManifests + (attempt.expectedUnits.map { [$0] } ?? [])
          guard manifests.allSatisfy({ !$0.isEmpty && $0.allSatisfy { !$0.isEmpty } && Set($0).count == $0.count }) else {
            throw AuthorityError.invalidState
          }
          var latestByManifest: [Int: [String: Transfer]] = [:]
          var transfersByManifestUnit: [Int: [String: Int]] = [:]
          for transfer in attempt.transfers {
            let manifest = transfer.manifest ?? 0
            guard manifests.indices.contains(manifest), manifests[manifest].contains(transfer.unit),
                  !transfer.id.isEmpty, !transfer.unit.isEmpty, transfer.completion?.isEmpty != true,
                  transferIDs.insert(transfer.id).inserted else { throw AuthorityError.invalidState }
            if let previous = latestByManifest[manifest]?[transfer.unit],
               !TakeAuthority.canRetryCompletion(previous.completion, provider: attempt.provider,
                                                 firstOfUnit: transfersByManifestUnit[manifest, default: [:]][transfer.unit] == 1) {
              throw AuthorityError.invalidState
            }
            latestByManifest[manifest, default: [:]][transfer.unit] = transfer
            transfersByManifestUnit[manifest, default: [:]][transfer.unit, default: 0] += 1
          }
          for manifest in previousManifests.indices {
            let source = attempt.previousFallbackTransfers?[manifest] ?? latestByManifest[manifest]?["whole"]?.id
            guard let source, TakeAuthority.canFallbackManifest(
              previousManifests[manifest], transfers: attempt.transfers, generation: manifest, sourceTransferID: source
            ) else { throw AuthorityError.invalidState }
          }
        }
      }
    }
  }

  private let journal: TakeJournal

  public init(journal: TakeJournal) {
    self.journal = journal
  }

  public func createTake(id: String, context: Data? = nil, directOutbox: Bool = false,
                         afterCreate: () throws -> Void = {}) throws -> Int64 {
    try change(afterCommit: { _ in try afterCreate() }) { state in
      guard !id.isEmpty, context?.isEmpty != true, !state.takes.contains(where: { $0.id == id }),
            state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
      let birth = state.nextBirth
      state.nextBirth += 1
      state.takes.append(Take(id: id, birth: birth, context: context, directOutbox: directOutbox ? true : nil,
                              cancelled: false, attempts: [Attempt(ordinal: 0, state: .pending, transfers: [])]))
      return birth
    }
  }

  public func migrateLegacyTake(id: String, readContext: () throws -> Data?) throws -> LegacyMigration {
    guard !id.isEmpty else { throw AuthorityError.invalidState }
    let results = try migrateLegacyInventory {
      guard let context = try readContext() else { return [] }
      return [(id: id, context: context)]
    }
    return results[id] ?? .absent
  }

  public func migrateLegacyInventory(read: () throws -> [(id: String, context: Data)]) throws -> [String: LegacyMigration] {
    try change { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      state.legacyMarkers = markers
      let entries = try read()
      guard Set(entries.map(\.id)).count == entries.count else { throw AuthorityError.invalidState }
      var results: [String: LegacyMigration] = [:]
      for entry in entries {
        guard !entry.id.isEmpty, !entry.context.isEmpty else { throw AuthorityError.invalidState }
        let markerAllowed = try markers.allows(entry.id)
        if let index = state.takes.firstIndex(where: { $0.id == entry.id }) {
          if state.takes[index].legacyMigrated == true && !markerAllowed {
            state.takes[index].cancelled = true
            state.takes[index].erasurePending = true
          }
          let take = state.takes[index]
          if take.cancelled || state.covers(take) { results[entry.id] = .blocked; continue }
          guard take.context == entry.context else { throw AuthorityError.invalidState }
          results[entry.id] = .existing
          continue
        }
        guard state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
        let blocked = state.clearThrough != nil || !markerAllowed
        state.takes.append(Take(id: entry.id, birth: state.nextBirth, context: blocked ? nil : entry.context,
                                cancelled: blocked, captureAdmitted: true, legacyMigrated: true,
                                erasurePending: blocked, attempts: [Attempt(ordinal: 0, state: .pending, transfers: [])]))
        state.nextBirth += 1
        results[entry.id] = blocked ? .blocked : .imported
      }
      return results
    }
  }

  public func migrateLegacyWinner(id: String, read: () throws -> (context: Data, payload: Data, audioURI: String)?) throws -> LegacyMigration {
    try migrateLegacyWinnerRecord(id: id, directOutbox: true) {
      guard let source = try read() else { return nil }
      guard !source.audioURI.isEmpty else { throw AuthorityError.invalidState }
      return (context: source.context, payload: source.payload, audioURI: source.audioURI)
    }
  }

  public func migrateLegacyHandoffWinner(id: String, read: () throws -> (context: Data, payload: Data)?) throws -> LegacyMigration {
    try migrateLegacyWinnerRecord(id: id, directOutbox: false) {
      guard let source = try read() else { return nil }
      return (context: source.context, payload: source.payload, audioURI: nil)
    }
  }

  private func migrateLegacyWinnerRecord(id: String, directOutbox: Bool,
                                         read: () throws -> (context: Data, payload: Data, audioURI: String?)?) throws -> LegacyMigration {
    guard !id.isEmpty else { throw AuthorityError.invalidState }
    return try change { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      state.legacyMarkers = markers
      guard let source = try read() else { return .absent }
      guard !source.context.isEmpty, !source.payload.isEmpty, source.audioURI?.isEmpty != true else { throw AuthorityError.invalidState }
      let allowed = try markers.allows(id)
      if let index = state.takes.firstIndex(where: { $0.id == id }) {
        if state.takes[index].legacyMigrated == true && !allowed {
          state.takes[index].cancelled = true
          state.takes[index].erasurePending = true
        }
        let take = state.takes[index]
        if take.cancelled || state.covers(take) { return .blocked }
        guard take.legacyMigrated == true, (take.directOutbox == true) == directOutbox,
              take.context == source.context, take.retainedAudio == source.audioURI,
              take.winnerOrdinal == 0, take.attempts[0].verdictPayload == source.payload else {
          throw AuthorityError.invalidState
        }
        return .existing
      }
      guard state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
      let blocked = state.clearThrough != nil || !allowed
      let attempt = Attempt(ordinal: 0, state: blocked ? .pending : .success, transfers: [],
                            verdictPayload: blocked ? nil : source.payload)
      state.takes.append(Take(id: id, birth: state.nextBirth, context: blocked ? nil : source.context,
                              retainedAudio: source.audioURI, directOutbox: directOutbox ? true : nil, cancelled: blocked, captureAdmitted: true,
                              legacyMigrated: true, legacyUnattributed: directOutbox ? nil : true,
                              erasurePending: blocked, attempts: [attempt],
                              winnerOrdinal: blocked ? nil : 0, winnerVersion: blocked ? nil : UUID().uuidString))
      state.nextBirth += 1
      return blocked ? .blocked : .imported
    }
  }

  public func createPublishedCapture(takeID: String, context: Data? = nil,
                                     publish: () throws -> Void, ownerIsCurrent: () throws -> Bool) throws -> Int64 {
    let birth = try createTake(id: takeID, context: context, afterCreate: publish)
    try markCapturePublished(takeID: takeID, ownerIsCurrent: ownerIsCurrent)
    return birth
  }

  public func createPublishedKeyboardCapture(takeID: String, defaults: UserDefaults,
                                             prepare: () throws -> Void = {}) throws -> Int64 {
    let ownerKey = "keyboard_recording_job_id"
    return try createPublishedCapture(takeID: takeID, publish: {
      try prepare()
      defaults.set(takeID, forKey: ownerKey)
      guard defaults.synchronize(), defaults.string(forKey: ownerKey) == takeID else {
        throw AuthorityError.blocked
      }
    }, ownerIsCurrent: {
      defaults.synchronize() && defaults.string(forKey: ownerKey) == takeID
    })
  }

  public func markCapturePublished(takeID: String, ownerIsCurrent: () throws -> Bool) throws {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            take.legacyMigrated != true, take.captureAdmitted != true, take.attempts.count == 1,
            take.attempts[0].state == .pending, take.attempts[0].transfers.isEmpty,
            try ownerIsCurrent() else { throw AuthorityError.blocked }
      state.takes[index].capturePublished = true
    }
  }

  public func writeDirectOutbox(takeID: String, write: () throws -> Void) throws {
    try change(afterCommit: { _ in try write() }) { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            take.attempts[0].state == .pending else { throw AuthorityError.blocked }
    }
  }

  public func writeLegacyRecovery(takeID: String?, write: () throws -> Void) throws {
    let allowed = try change(afterCommit: { allowed in
      if allowed { try write() }
    }) { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      state.legacyMarkers = markers
      guard try markers.allows(takeID) else { return false }
      if let id = takeID, !id.isEmpty, let take = state.takes.first(where: { $0.id == id }) {
        return take.legacyMigrated == true && !take.cancelled && !state.covers(take) && take.winnerOrdinal == nil
      }
      return state.clearThrough == nil
    }
    if !allowed { throw AuthorityError.blocked }
  }

  /// Admission for a legacy upload, which has no take of its own: it starts only while its owner's
  /// History row has not been removed (`dropLegacy`) and no marker has dropped it.
  public func admitLegacyUpload(takeID: String, start: () throws -> Void) throws {
    let allowed = try change(afterCommit: { allowed in
      if allowed { try start() }
    }) { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      state.legacyMarkers = markers
      guard try markers.allows(takeID) else { return false }
      let owner = takeID.replacingOccurrences(of: "-retry-[0-9]+$", with: "", options: .regularExpression)
      return !state.takes.contains { ($0.id == takeID || $0.id == owner) && $0.cancelled }
    }
    if !allowed { throw AuthorityError.blocked }
  }

  public func admitCapture(takeID: String, ownerIsCurrent: () throws -> Bool, start: () throws -> Void) throws {
    try change(afterCommit: { _ in try start() }) { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            take.capturePublished == true, take.captureAdmitted != true, take.attempts.count == 1,
            take.attempts[0].state == .pending, take.attempts[0].transfers.isEmpty,
            try ownerIsCurrent() else { throw AuthorityError.blocked }
      state.takes[index].captureAdmitted = true
    }
  }

  public func liveTakeIDs() throws -> [String] {
    try journal.transaction { record, _ in
      guard let record else { return [] }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      return state.takes.filter { !$0.cancelled && !state.covers($0) }.map(\.id)
    }
  }

  public func blockedTakeIDs() throws -> [String] {
    try journal.transaction { record, _ in
      guard let record else { return [] }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      return state.takes.filter { $0.cancelled || state.covers($0) }.map(\.id)
    }
  }

  public func bindContext(takeID: String, context: Data) throws {
    guard !context.isEmpty else { throw AuthorityError.invalidState }
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil else { throw AuthorityError.blocked }
      if let captured = take.context {
        guard captured == context else { throw AuthorityError.invalidState }
      } else {
        guard take.attempts.allSatisfy({ $0.transfers.isEmpty && $0.state == .pending }) else {
          throw AuthorityError.blocked
        }
        state.takes[index].context = context
      }
    }
  }

  public func context(takeID: String) throws -> Data? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take) else { throw AuthorityError.blocked }
      return take.context
    }
  }

  public func isLegacyUnattributed(takeID: String) throws -> Bool {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take) else { throw AuthorityError.blocked }
      return take.legacyUnattributed == true
    }
  }

  public func retainAudio(takeID: String, uri: String, sourceURI: String? = nil, copy: () throws -> Void) throws {
    guard !uri.isEmpty else { throw AuthorityError.invalidState }
    try change(afterCommit: { _ in try copy() }) { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            take.retainedAudio == nil || (take.retainedAudio == uri && take.retainedSourceAudio == sourceURI)
      else { throw AuthorityError.blocked }
      state.takes[index].retainedAudio = uri
      state.takes[index].retainedSourceAudio = sourceURI
    }
  }

  public func retainedAudio(takeID: String) throws -> String? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take) else { throw AuthorityError.blocked }
      return take.retainedAudio
    }
  }

  @discardableResult
  func beginAudioErasure(takeID: String, winnerVersion: String?, historyRevision: String,
                         proof: (String, String?, [(id: String, uri: String)], Set<String>) throws -> [String],
                         erase: (String, String?) throws -> Void) throws -> AudioErasureIntent {
    guard !historyRevision.isEmpty, historyRevision.utf8.count <= 256 else { throw AuthorityError.invalidState }
    return try change(afterCommit: { intent in try erase(intent.uri, intent.source) }) { state -> AudioErasureIntent in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard take.cancelled || state.covers(take) ||
              (take.winnerVersion == winnerVersion && winnerVersion != nil &&
                (take.historyAcknowledged || take.winnerOrdinal.map { take.attempts[$0].state == .silence } == true)),
            let uri = take.retainedAudio else { throw AuthorityError.blocked }
      let references = state.takes.flatMap { entry in
        [entry.retainedAudio, entry.retainedSourceAudio].compactMap { $0 }.map { (id: entry.id, uri: $0) }
      }
      // The take's own record never counts as another holder of its audio.
      let live = Set(state.takes.filter { !($0.cancelled || state.covers($0)) && $0.id != takeID }.map(\.id))
      let ids = try proof(uri, take.retainedSourceAudio, references, live).sorted()
      guard ids.contains(takeID), ids.allSatisfy({ !$0.isEmpty }), Set(ids).count == ids.count else { throw AuthorityError.invalidState }
      let intent = AudioErasureIntent(uri: uri, source: take.retainedSourceAudio,
                                      historyRevision: historyRevision, referenceIDs: ids)
      state.takes[index].audioErasureIntent = intent
      return intent
    }
  }

  func finishAudioErasure(takeID: String, historyRevision: String,
                          proof: (String, String?, [(id: String, uri: String)], Set<String>) throws -> [String],
                          retire: ([String], String) throws -> Void,
                          verifyAbsent: (String, String?) throws -> Bool) throws {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard let intent = take.audioErasureIntent, !historyRevision.isEmpty,
            historyRevision.utf8.count <= 256 else { throw AuthorityError.blocked }
      let references = state.takes.flatMap { entry in
        [entry.retainedAudio, entry.retainedSourceAudio].compactMap { $0 }.map { (id: entry.id, uri: $0) }
      }
      // The take's own record never counts as another holder of its audio.
      let live = Set(state.takes.filter { !($0.cancelled || state.covers($0)) && $0.id != takeID }.map(\.id))
      let ids = try proof(intent.uri, intent.source, references, live)
      guard Set(ids).isSubset(of: Set(intent.referenceIDs)), try verifyAbsent(intent.uri, intent.source) else {
        throw AuthorityError.blocked
      }
      try retire(intent.referenceIDs, historyRevision)
      state.takes[index].retainedAudio = nil
      state.takes[index].retainedSourceAudio = nil
      state.takes[index].audioErasureIntent = nil
    }
  }

  public func clear(verifiedActiveTakeID: String?) throws {
    try clear(verifiedActiveTake: { verifiedActiveTakeID })
  }

  public func clear(verifiedActiveTake: () throws -> String?, legacyIDs: () throws -> [String] = { [] }) throws {
    try change { state in
      let legacy = try legacyIDs()
      guard Set(legacy).count == legacy.count, legacy.allSatisfy({ !$0.isEmpty }) else { throw AuthorityError.invalidState }
      for id in legacy where !state.takes.contains(where: { $0.id == id }) {
        guard state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
        state.takes.append(Take(id: id, birth: state.nextBirth, cancelled: false,
                                captureAdmitted: true, legacyMigrated: true,
                                attempts: [Attempt(ordinal: 0, state: .pending, transfers: [])]))
        state.nextBirth += 1
      }
      var exemption: String?
      if let id = try verifiedActiveTake() {
        guard let take = state.takes.first(where: { $0.id == id }), !state.covers(take), !take.cancelled else {
          throw AuthorityError.invalidState
        }
        exemption = id
      }
      let previouslyCovered = Set(state.takes.filter { state.covers($0) }.map(\.id))
      state.clearThrough = state.nextBirth - 1
      state.clearExemption = exemption
      for index in state.takes.indices where state.covers(state.takes[index]) && !previouslyCovered.contains(state.takes[index].id) {
        state.takes[index].erasurePending = true
      }
    }
  }

  public func coverDiscoveredLegacy(read: () throws -> [String]) throws {
    try change { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      state.legacyMarkers = markers
      guard state.clearThrough != nil || markers.cutoff != nil || !markers.dropped.isEmpty else { return }
      let ids = try read()
      guard Set(ids).count == ids.count, ids.allSatisfy({ !$0.isEmpty }) else { throw AuthorityError.invalidState }
      for id in ids {
        if let index = state.takes.firstIndex(where: { $0.id == id }) {
          guard state.takes[index].legacyMigrated == true else { continue }
          if try !markers.allows(id) {
            state.takes[index].cancelled = true
            state.takes[index].erasurePending = true
          }
          continue
        }
        let blocked = state.clearThrough != nil ? true : try !markers.allows(id)
        guard blocked else { continue }
        guard state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
        state.takes.append(Take(id: id, birth: state.nextBirth, cancelled: true,
                                captureAdmitted: true, legacyMigrated: true, erasurePending: true,
                                attempts: [Attempt(ordinal: 0, state: .pending, transfers: [])]))
        state.nextBirth += 1
      }
    }
  }

  /// A removed History row that has no native take of its own. The ids join the dropped markers
  /// that legacy admission and recovery already read (a retry job id resolves to its owner), and
  /// each becomes a cancelled record, so the row's removal outlives the row and `blockedTakeIDs`
  /// reports it.
  public func dropLegacy(takeIDs: [String]) throws {
    guard takeIDs.allSatisfy({ !$0.isEmpty }) else { throw AuthorityError.invalidState }
    try change { state in
      var markers = state.legacyMarkers ?? TakeJournal.LegacyMarkers(cutoff: nil, exemption: nil, dropped: [])
      try markers.merge(journal.legacyMarkers())
      markers.dropped = Array(Set(markers.dropped + takeIDs)).sorted()
      state.legacyMarkers = markers
      for id in Set(takeIDs) {
        if let index = state.takes.firstIndex(where: { $0.id == id }) {
          guard state.takes[index].legacyMigrated == true else { continue }
          state.takes[index].cancelled = true
          continue
        }
        guard state.nextBirth < Int64.max else { throw AuthorityError.invalidState }
        state.takes.append(Take(id: id, birth: state.nextBirth, cancelled: true,
                                captureAdmitted: true, legacyMigrated: true,
                                attempts: [Attempt(ordinal: 0, state: .pending, transfers: [])]))
        state.nextBirth += 1
      }
    }
  }

  public func stageLegacyAudioErasure(read: () throws -> [(id: String, uri: String)]) throws {
    try change { state in
      let entries = try read()
      guard Set(entries.map(\.id)).count == entries.count,
            entries.allSatisfy({ !$0.id.isEmpty && !$0.uri.isEmpty }) else { throw AuthorityError.invalidState }
      for entry in entries {
        guard let index = state.takes.firstIndex(where: { $0.id == entry.id }) else { continue }
        let take = state.takes[index]
        guard take.cancelled || state.covers(take) else { continue }
        // A native take's audio is owned by its own record; a legacy record naming it stages nothing.
        guard take.legacyMigrated == true, take.directOutbox != true else { continue }
        guard take.retainedAudio == nil || take.retainedAudio == entry.uri else { throw AuthorityError.invalidState }
        state.takes[index].retainedAudio = entry.uri
        state.takes[index].erasurePending = true
      }
    }
  }

  public func eraseCoveredDirectOutbox(read: () throws -> [String],
                                       erase: ([String], [(id: String, uri: String)], Set<String>) throws -> Void) throws {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.invalidState }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      let ids = try read()
      guard Set(ids).count == ids.count, ids.allSatisfy({ !$0.isEmpty }) else { throw AuthorityError.invalidState }
      let covered = ids.filter { id in
        guard let take = state.takes.first(where: { $0.id == id }) else { return state.clearThrough != nil }
        return take.cancelled || state.covers(take)
      }
      let native = state.takes.flatMap { take in
        [take.retainedAudio, take.retainedSourceAudio].compactMap { $0 }.map { (id: take.id, uri: $0) }
      }
      let live = Set(state.takes.filter { !($0.cancelled || state.covers($0)) }.map(\.id))
      try erase(covered, native, live)
    }
  }

  /// Erases a covered take's source-only recording inside one journal transaction, so the proof's
  /// view of every native reference cannot change before the file goes.
  public func eraseCoveredSource(takeID: String,
                                 proof: (String, [(id: String, uri: String)], Set<String>) throws -> Void,
                                 erase: (String) throws -> Void) throws {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard take.cancelled || state.covers(take), take.retainedAudio == nil,
            let source = take.retainedSourceAudio else { throw AuthorityError.blocked }
      let references = state.takes.flatMap { entry in
        [entry.retainedAudio, entry.retainedSourceAudio].compactMap { $0 }.map { (id: entry.id, uri: $0) }
      }
      // The take's own record never counts as another holder of its audio.
      let live = Set(state.takes.filter { !($0.cancelled || state.covers($0)) && $0.id != takeID }.map(\.id))
      try proof(source, references, live)
      try erase(source)
    }
  }

  /// Runs `body` inside one journal transaction with every native audio reference and the ids of
  /// the takes the Clear fence and cancellation do not cover, so a proof and the removal it
  /// guards see the same journal.
  public func withAudioReferences<T>(_ body: ([(id: String, uri: String)], Set<String>) throws -> T) throws -> T {
    try journal.transaction { record, _ in
      guard let record else { return try body([], []) }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      let native = state.takes.flatMap { take in
        [take.retainedAudio, take.retainedSourceAudio].compactMap { $0 }.map { (id: take.id, uri: $0) }
      }
      return try body(native, Set(state.takes.filter { !($0.cancelled || state.covers($0)) }.map(\.id)))
    }
  }

  /// Every native audio reference with the take that holds it, read in one transaction.
  public func nativeAudioReferences() throws -> [(id: String, uri: String)] {
    try journal.transaction { record, _ in
      guard let record else { return [] }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      return state.takes.flatMap { take in
        [take.retainedAudio, take.retainedSourceAudio].compactMap { $0 }.map { (id: take.id, uri: $0) }
      }
    }
  }

  public func withCoveredLegacy(read: () throws -> [String], erase: ([String]) throws -> Void) throws {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.invalidState }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      let ids = try read()
      guard Set(ids).count == ids.count, ids.allSatisfy({ !$0.isEmpty }) else { throw AuthorityError.invalidState }
      let covered = ids.filter { id in
        guard let take = state.takes.first(where: { $0.id == id }) else { return state.clearThrough != nil }
        return take.cancelled || state.covers(take)
      }
      try erase(covered)
    }
  }

  public func pendingErasures() throws -> [String] {
    try journal.transaction { record, _ in
      guard let record else { return [] }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      return state.takes.filter { $0.erasurePending ?? state.covers($0) }.map(\.id)
    }
  }

  public func erasureAudio(takeID: String) throws -> String? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard (state.covers(take) || take.cancelled), take.erasurePending != false else { throw AuthorityError.blocked }
      return take.retainedAudio
    }
  }

  public func erasureSourceAudio(takeID: String) throws -> String? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard (state.covers(take) || take.cancelled), take.erasurePending != false else { throw AuthorityError.blocked }
      return take.retainedSourceAudio
    }
  }

  public func confirmErasure(takeID: String, verifyAbsent: () throws -> Bool) throws {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard state.covers(take) || take.cancelled else { throw AuthorityError.blocked }
      if take.erasurePending == false { return }
      guard take.audioErasureIntent == nil, try verifyAbsent() else { throw AuthorityError.blocked }
      state.takes[index].erasurePending = false
      state.takes[index].retainedAudio = nil
      state.takes[index].retainedSourceAudio = nil
      state.takes[index].directOutbox = nil
      state.takes[index].context = nil
      state.takes[index].winnerOrdinal = nil
      state.takes[index].winnerVersion = nil
      state.takes[index].historyAcknowledged = false
      state.takes[index].initialDeliveryClaimed = false
      state.takes[index].initialCopyClaimed = false
      state.takes[index].deferredCopy = nil
      for attempt in state.takes[index].attempts.indices {
        state.takes[index].attempts[attempt].state = .failed
        state.takes[index].attempts[attempt].verdictPayload = nil
        state.takes[index].attempts[attempt].context = nil
        for transfer in state.takes[index].attempts[attempt].transfers.indices {
          state.takes[index].attempts[attempt].transfers[transfer].completion = nil
        }
      }
    }
  }

  public func cancel(takeID: String, afterCancel: () throws -> Void = {}) throws {
    try change(afterCommit: { _ in try afterCancel() }) { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      state.takes[index].cancelled = true
      if state.takes[index].retainedAudio != nil || state.takes[index].directOutbox == true {
        state.takes[index].erasurePending = true
      }
    }
  }

  public func cancelCurrentCapture(takeID: String, ownerIsCurrent: () throws -> Bool,
                                   afterCommit: () throws -> Void) throws {
    try change(afterCommit: { _ in try afterCommit() }) { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard try ownerIsCurrent() else { throw AuthorityError.blocked }
      state.takes[index].cancelled = true
      if state.takes[index].retainedAudio != nil || state.takes[index].directOutbox == true {
        state.takes[index].erasurePending = true
      }
    }
  }

  // Only the first attempt, or the one Automatic registered as the live capture's own local
  // continuation, may be the take's initial insertion or copy; an ordinary Retry is History-only.
  // True while an attempt has admitted audio whose delivery is not known to have failed.
  private static func hasUnresolvedTransfer(_ attempt: Attempt) -> Bool {
    guard attempt.state == .pending, !attempt.transfers.isEmpty else { return false }
    switch attempt.provider {
    case .cloud: return classifyCloud(attempt) != .failure
    case .byok: return classifyProvider(attempt) != .failure
    case .local, nil: return false
    }
  }

  private static func mayDeliverInitially(_ take: Take, _ ordinal: Int) -> Bool {
    ordinal == 0 || take.attempts[ordinal].automaticContinuation == true
  }

  public func registerRetry(takeID: String, context: Data? = nil, continuation: Bool = false) throws -> Int {
    guard context?.isEmpty != true else { throw AuthorityError.invalidState }
    return try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !state.takes[index].cancelled, !state.covers(state.takes[index]),
            !state.takes[index].attempts.contains(where: { $0.state == .success || $0.state == .silence }) else {
        throw AuthorityError.blocked
      }
      // An earlier attempt that sent audio and has no confirmed outcome may still be answered, so a
      // new attempt would send the same audio twice; only a classified failure or an unsent attempt clears the way.
      guard !state.takes[index].attempts.contains(where: Self.hasUnresolvedTransfer) else { throw AuthorityError.blocked }
      let ordinal = state.takes[index].attempts.count
      state.takes[index].attempts.append(Attempt(ordinal: ordinal, state: .pending, transfers: [], context: context,
                                                      automaticContinuation: continuation ? true : nil))
      return ordinal
    }
  }

  public func bindAttemptProvider(takeID: String, ordinal: Int, provider: AttemptProvider) throws {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      let attempt = take.attempts[ordinal]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil, attempt.state == .pending else {
        throw AuthorityError.blocked
      }
      guard attempt.provider == nil || attempt.provider == provider else { throw AuthorityError.invalidState }
      guard attempt.provider != nil || provider == .cloud || (attempt.expectedUnits == nil && attempt.transfers.isEmpty) else {
        throw AuthorityError.invalidState
      }
      state.takes[index].attempts[ordinal].provider = provider
    }
  }

  public func declareUnits(takeID: String, ordinal: Int, units: [String]) throws {
    try change { state in
      guard !units.isEmpty, units.allSatisfy({ !$0.isEmpty }), Set(units).count == units.count else {
        throw AuthorityError.invalidState
      }
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            take.attempts[ordinal].state == .pending else {
        throw AuthorityError.blocked
      }
      guard take.attempts[ordinal].provider != .local else { throw AuthorityError.invalidState }
      if take.attempts[ordinal].provider == nil { state.takes[index].attempts[ordinal].provider = .cloud }
      if let declared = take.attempts[ordinal].expectedUnits {
        guard declared == units else { throw AuthorityError.invalidState }
      } else {
        guard take.attempts[ordinal].transfers.isEmpty else { throw AuthorityError.invalidState }
        state.takes[index].attempts[ordinal].expectedUnits = units
      }
    }
  }

  public func replaceManifestAfterFallback(takeID: String, ordinal: Int, sourceTransferID: String, units: [String]) throws {
    try change { state in
      guard !units.isEmpty, units.allSatisfy({ !$0.isEmpty }), Set(units).count == units.count else {
        throw AuthorityError.invalidState
      }
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      let attempt = take.attempts[ordinal]
      let generation = attempt.previousManifests?.count ?? 0
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil,
            attempt.state == .pending else { throw AuthorityError.blocked }
      let previousSources: [String]
      if let sources = attempt.previousFallbackTransfers {
        previousSources = sources
      } else {
        previousSources = try (attempt.previousManifests ?? []).indices.map { oldGeneration in
          guard let source = attempt.transfers.last(where: { ($0.manifest ?? 0) == oldGeneration && $0.unit == "whole" }) else {
            throw AuthorityError.invalidState
          }
          return source.id
        }
      }
      if generation > 0, attempt.expectedUnits == units, previousSources.last == sourceTransferID {
        return
      }
      guard let expected = attempt.expectedUnits,
            Self.canFallbackManifest(expected, transfers: attempt.transfers, generation: generation, sourceTransferID: sourceTransferID) else {
        throw AuthorityError.blocked
      }
      state.takes[index].attempts[ordinal].previousManifests = (attempt.previousManifests ?? []) + [expected]
      state.takes[index].attempts[ordinal].previousFallbackTransfers = previousSources + [sourceTransferID]
      state.takes[index].attempts[ordinal].expectedUnits = units
    }
  }

  public func admit(takeID: String, ordinal: Int, transferID: String, unit: String,
                    purpose: TransferPurpose? = nil, authorize: () throws -> Bool = { true },
                    resume: () throws -> Void) throws {
    try change(afterCommit: { _ in try resume() }) { state in
      guard !transferID.isEmpty, !unit.isEmpty else { throw AuthorityError.invalidState }
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      if let purpose {
        let provider = take.attempts[ordinal].provider
        guard (provider == .cloud && (purpose == .cloudTranscribe || (purpose == .cloudFused && unit == "whole"))) ||
              (provider == .byok && purpose == .providerTranscribe && unit == "whole") else { throw AuthorityError.invalidState }
      }
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil, take.attempts[ordinal].state == .pending,
            take.attempts[ordinal].expectedUnits?.contains(unit) == true,
            !take.attempts.prefix(ordinal).contains(where: { $0.state == .success || $0.state == .silence || Self.hasUnresolvedTransfer($0) }) else {
        throw AuthorityError.blocked
      }
      guard try authorize() else { throw AuthorityError.blocked }
      guard !state.takes.flatMap(\.attempts).flatMap(\.transfers).contains(where: { $0.id == transferID }) else {
        throw AuthorityError.duplicateTransfer
      }
      let generation = take.attempts[ordinal].previousManifests?.count ?? 0
      let sameUnit = take.attempts[ordinal].transfers.filter { ($0.manifest ?? 0) == generation && $0.unit == unit }
      if let previous = sameUnit.last,
         !Self.canRetryCompletion(previous.completion, provider: take.attempts[ordinal].provider, firstOfUnit: sameUnit.count == 1) {
        throw AuthorityError.duplicateTransfer
      }
      state.takes[index].attempts[ordinal].transfers.append(Transfer(id: transferID, unit: unit, manifest: generation == 0 ? nil : generation, purpose: purpose))
    }
  }

  public func retainCompletion(takeID: String, ordinal: Int, transferID: String, completion: Data) throws {
    try change { state in
      guard !completion.isEmpty else { throw AuthorityError.invalidState }
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard state.takes[index].attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      guard !state.takes[index].cancelled, !state.covers(state.takes[index]),
            state.takes[index].winnerOrdinal == nil else { throw AuthorityError.blocked }
      guard let transfer = state.takes[index].attempts[ordinal].transfers.firstIndex(where: { $0.id == transferID }) else {
        throw AuthorityError.invalidState
      }
      let prior = state.takes[index].attempts[ordinal].transfers[transfer].completion
      guard prior == nil || prior == completion else { throw AuthorityError.invalidState }
      state.takes[index].attempts[ordinal].transfers[transfer].completion = completion
    }
  }

  public enum CloudDisposition: Equatable {
    case pending
    case silence
    case needsProcessing
    case failure
    case unclassified
  }

  private struct CloudCompletion: Decodable {
    let status: Int
    let body: Data
    let errorDomain: String?
    let errorCode: Int?
  }

  private struct ProviderCompletion: Decodable {
    let version: Int
    let status: Int?
    let body: String?
    let errorCode: String?
    let promptUnsupported: Bool?
  }

  private struct ProviderTranscript: Decodable { let text: String }

  // Foundation keeps the first duplicate key; the renderer's JSON.parse keeps the last.
  private static func hasOneTextKey(_ data: Data) -> Bool {
    let bytes = [UInt8](data)
    var index = 0
    var count = 0
    while index < bytes.count {
      guard bytes[index] == 0x22 else { index += 1; continue }
      let start = index
      index += 1
      var closed = false
      while index < bytes.count {
        if bytes[index] == 0x5C { index += 2; continue }
        if bytes[index] == 0x22 { index += 1; closed = true; break }
        index += 1
      }
      guard closed, index <= bytes.count else { return false }
      let stringData = Data(bytes[start..<index])
      guard let key = try? JSONDecoder().decode(String.self, from: stringData) else { return false }
      var next = index
      while next < bytes.count && [0x20, 0x09, 0x0A, 0x0D].contains(bytes[next]) { next += 1 }
      if next < bytes.count && bytes[next] == 0x3A && key == "text" {
        count += 1
        if count > 1 { return false }
      }
    }
    return count == 1
  }

  private static let providerTrimCharacters = CharacterSet(charactersIn:
    "\u{0009}\u{000A}\u{000B}\u{000C}\u{000D}\u{0020}\u{00A0}\u{1680}" +
    "\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}" +
    "\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")

  // A custom server that refuses the dictionary prompt (a 400 or 422 the transport classified) gets one
  // prompt-less transfer; only the unit's first transfer can be answered that way.
  private static func canRetryCompletion(_ data: Data?, provider: AttemptProvider?, firstOfUnit: Bool) -> Bool {
    guard let data else { return false }
    if provider == .byok {
      guard let response = try? JSONDecoder().decode(ProviderCompletion.self, from: data), response.version == 1,
            (response.status == nil) != (response.errorCode == nil) else { return false }
      guard let status = response.status else { return false }
      if response.promptUnsupported == true { return firstOfUnit && (status == 400 || status == 422) }
      return status >= 500 && status != 501
    }
    guard let response = try? JSONDecoder().decode(CloudCompletion.self, from: data),
          response.errorDomain == nil, response.errorCode == nil else { return false }
    return response.status >= 500 && response.status != 501
  }

  private static func canFallbackCloudCompletion(_ data: Data?, allowUnavailable: Bool) -> Bool {
    guard let data, let response = try? JSONDecoder().decode(CloudCompletion.self, from: data),
          response.errorDomain == nil, response.errorCode == nil else { return false }
    if allowUnavailable && [404, 405, 501].contains(response.status) { return true }
    guard response.status != 200, let body = String(data: response.body, encoding: .utf8) else { return false }
    let pattern = "model\\s+does\\s+not\\s+support\\s+the\\s+format|does\\s+not\\s+support\\s+the\\s+format|unsupported\\s+(audio\\s+)?format|format\\s+(is\\s+)?not\\s+supported"
    return body.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
  }

  private static func canFallbackManifest(_ units: [String], transfers: [Transfer], generation: Int, sourceTransferID: String) -> Bool {
    let admitted = transfers.filter { ($0.manifest ?? 0) == generation }
    guard admitted.allSatisfy({ $0.completion != nil }),
          let source = admitted.first(where: { $0.id == sourceTransferID }), units.contains(source.unit),
          admitted.last(where: { $0.unit == source.unit })?.id == sourceTransferID,
          canFallbackCloudCompletion(source.completion, allowUnavailable: units == ["whole"]) else { return false }
    for unit in units {
      guard let transfer = admitted.last(where: { $0.unit == unit }) else { continue }
      if transfer.id == sourceTransferID { continue }
      guard let data = transfer.completion, let response = try? JSONDecoder().decode(CloudCompletion.self, from: data),
            response.errorDomain == nil, response.errorCode == nil else { return false }
      let body = String(data: response.body, encoding: .utf8) ?? ""
      let silent = response.status == 422 &&
        (body.range(of: "NO_SPEECH_DETECTED", options: .caseInsensitive) != nil ||
         body.range(of: "no speech", options: .caseInsensitive) != nil)
      guard response.status == 200 || silent || canFallbackCloudCompletion(data, allowUnavailable: false) else { return false }
    }
    return true
  }

  public func classifyCloud(takeID: String, ordinal: Int) throws -> CloudDisposition {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil || take.winnerOrdinal == ordinal else {
        throw AuthorityError.blocked
      }
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      return Self.classifyCloud(take.attempts[ordinal])
    }
  }

  public func classifyProvider(takeID: String, ordinal: Int) throws -> CloudDisposition {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil || take.winnerOrdinal == ordinal else {
        throw AuthorityError.blocked
      }
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      return Self.classifyProvider(take.attempts[ordinal])
    }
  }

  // URLError codes that mean the request never left the device (no route, host or DNS answer,
  // roaming or cellular data off). A lost connection or timeout is left out: the server may have
  // received the audio, so those stay unclassified and are never resent.
  public static func isUndeliveredTransportError(domain: String?, code: Int?) -> Bool {
    guard domain == NSURLErrorDomain, let code else { return false }
    return [NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorDNSLookupFailed,
            NSURLErrorNotConnectedToInternet, NSURLErrorInternationalRoamingOff,
            NSURLErrorDataNotAllowed].contains(code)
  }

  private static func classifyProvider(_ attempt: Attempt) -> CloudDisposition {
    guard attempt.provider == .byok else { return .unclassified }
    guard let expected = attempt.expectedUnits else { return .pending }
    guard expected == ["whole"] else { return .unclassified }
    let generation = attempt.previousManifests?.count ?? 0
    guard let data = attempt.transfers.last(where: { ($0.manifest ?? 0) == generation && $0.unit == "whole" })?.completion else {
      return .pending
    }
    if let completion = try? JSONDecoder().decode(ProviderCompletion.self, from: data),
       completion.version == 1, completion.status == nil, completion.body == nil,
       completion.errorCode == "PROVIDER_UNDELIVERED" { return .failure }
    // Response rejects a body with status 204 or 205, even if a server sent one.
    if let completion = try? JSONDecoder().decode(ProviderCompletion.self, from: data),
       completion.version == 1, completion.errorCode == nil,
       let status = completion.status, (400...599).contains(status) { return .failure }
    guard let completion = try? JSONDecoder().decode(ProviderCompletion.self, from: data),
          completion.version == 1, completion.errorCode == nil,
          let status = completion.status, (200..<300).contains(status), status != 204, status != 205,
          let body = completion.body, let bodyData = body.data(using: .utf8),
          hasOneTextKey(bodyData),
          let transcript = try? JSONDecoder().decode(ProviderTranscript.self, from: bodyData) else {
      return .unclassified
    }
    return transcript.text.trimmingCharacters(in: providerTrimCharacters).isEmpty ? .silence : .needsProcessing
  }

  private static func classifyCloud(_ attempt: Attempt) -> CloudDisposition {
    guard let expected = attempt.expectedUnits else { return .pending }
    var allSilent = true
    var incomplete = false
    var unclassified = false
    var failed = false
    let generation = attempt.previousManifests?.count ?? 0
    for unit in expected {
      guard let data = attempt.transfers.last(where: { ($0.manifest ?? 0) == generation && $0.unit == unit })?.completion else {
        incomplete = true
        continue
      }
      guard let response = try? JSONDecoder().decode(CloudCompletion.self, from: data) else {
        unclassified = true
        continue
      }
      if Self.isUndeliveredTransportError(domain: response.errorDomain, code: response.errorCode) {
        failed = true
        allSilent = false
        continue
      }
      guard response.errorDomain == nil, response.errorCode == nil else {
        unclassified = true
        continue
      }
      let body = String(data: response.body, encoding: .utf8) ?? ""
      let silent = response.status == 422 &&
        (body.range(of: "NO_SPEECH_DETECTED", options: .caseInsensitive) != nil ||
         body.range(of: "no speech", options: .caseInsensitive) != nil)
      if !silent {
        allSilent = false
        if (400...599).contains(response.status) { failed = true }
        else if response.status != 200 { unclassified = true }
      }
    }
    if unclassified { return .unclassified }
    if incomplete { return .pending }
    if failed { return .failure }
    return allSilent ? .silence : .needsProcessing
  }

  public struct RecoveryTransfer {
    public let unit: String
    public let transferID: String
    public let completed: Bool
    public let purpose: TransferPurpose?
  }

  public struct RecoveryAttempt {
    public let ordinal: Int
    public let provider: AttemptProvider?
    public let context: Data?
    public let expectedUnits: [String]?
    public let transfers: [RecoveryTransfer]
  }

  public func recoveryAttempts(takeID: String) throws -> [RecoveryAttempt] {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take) else { throw AuthorityError.blocked }
      return take.attempts.filter { $0.state == .pending && (take.winnerOrdinal == nil || take.winnerOrdinal == $0.ordinal) }.map { attempt in
        let generation = attempt.previousManifests?.count ?? 0
        let transfers = attempt.transfers.filter { ($0.manifest ?? 0) == generation }
        return RecoveryAttempt(ordinal: attempt.ordinal, provider: attempt.provider, context: attempt.context,
          expectedUnits: attempt.expectedUnits,
          transfers: transfers.map { RecoveryTransfer(unit: $0.unit, transferID: $0.id, completed: $0.completion != nil, purpose: $0.purpose) })
      }
    }
  }

  public func completion(takeID: String, ordinal: Int, transferID: String) throws -> Data? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil || take.winnerOrdinal == ordinal else {
        throw AuthorityError.blocked
      }
      guard take.attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      guard let transfer = take.attempts[ordinal].transfers.first(where: { $0.id == transferID }) else {
        throw AuthorityError.invalidState
      }
      return transfer.completion
    }
  }

  public func abandonInterruptedAttempt(takeID: String, ordinal: Int) throws -> Int? {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard state.takes[index].attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil else { throw AuthorityError.blocked }
      let attempt = take.attempts[ordinal]
      let generation = attempt.previousManifests?.count ?? 0
      guard attempt.state == .pending,
            attempt.transfers.filter({ ($0.manifest ?? 0) == generation }).allSatisfy({ $0.completion != nil }) else { throw AuthorityError.blocked }
      switch attempt.provider {
      case .cloud: guard Self.classifyCloud(attempt) == .pending else { throw AuthorityError.blocked }
      case .byok: guard Self.classifyProvider(attempt) == .pending else { throw AuthorityError.blocked }
      case .local, nil: break
      }
      state.takes[index].attempts[ordinal].state = .failed
      for item in state.takes[index].attempts {
        if item.state == .pending { break }
        if item.state == .success || item.state == .silence {
          state.takes[index].winnerOrdinal = item.ordinal
          state.takes[index].winnerVersion = UUID().uuidString
          break
        }
      }
      return state.takes[index].winnerOrdinal
    }
  }

  public func recordRecoveredSuccess(takeID: String, ordinal: Int, transferIDs: [String], payload: Data) throws -> Int? {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard state.takes[index].attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), take.winnerOrdinal == nil, !payload.isEmpty else { throw AuthorityError.blocked }
      let attempt = take.attempts[ordinal]
      guard attempt.state == .pending, let units = attempt.expectedUnits, !units.isEmpty else { throw AuthorityError.blocked }
      switch attempt.provider {
      case .cloud: guard Self.classifyCloud(attempt) == .needsProcessing else { throw AuthorityError.blocked }
      case .byok: guard Self.classifyProvider(attempt) == .needsProcessing else { throw AuthorityError.blocked }
      case .local, nil: throw AuthorityError.blocked
      }
      let generation = attempt.previousManifests?.count ?? 0
      let latest = units.compactMap { unit in
        attempt.transfers.last(where: { ($0.manifest ?? 0) == generation && $0.unit == unit })
      }
      guard latest.count == units.count, latest.allSatisfy({ $0.completion != nil }),
            latest.map(\.id) == transferIDs else { throw AuthorityError.blocked }
      state.takes[index].attempts[ordinal].state = .success
      state.takes[index].attempts[ordinal].verdictPayload = payload
      for item in state.takes[index].attempts {
        if item.state == .pending { break }
        if item.state == .success || item.state == .silence {
          state.takes[index].winnerOrdinal = item.ordinal
          state.takes[index].winnerVersion = UUID().uuidString
          break
        }
      }
      return state.takes[index].winnerOrdinal
    }
  }

  public func recordVerdict(takeID: String, ordinal: Int, verdict: Verdict) throws -> Int? {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard state.takes[index].attempts.indices.contains(ordinal) else { throw AuthorityError.unknownAttempt }
      guard !state.takes[index].cancelled, !state.covers(state.takes[index]) else { throw AuthorityError.blocked }
      if let winner = state.takes[index].winnerOrdinal { return winner }
      let kind: AttemptState
      let payload: Data?
      switch verdict {
      case .failure: kind = .failed; payload = nil
      case .silence: kind = .silence; payload = nil
      case .success(let text):
        guard !text.isEmpty else { throw AuthorityError.invalidState }
        kind = .success; payload = text
      }
      let current = state.takes[index].attempts[ordinal]
      if kind == .success && (current.provider == .cloud || current.provider == .byok) {
        throw AuthorityError.blocked
      }
      if kind == .failed {
        switch current.provider {
        // An attempt that admitted no transfer sent nothing, so it can fail before any response exists.
        case .byok: guard current.transfers.isEmpty || Self.classifyProvider(current) == .failure else { throw AuthorityError.blocked }
        case .cloud: guard current.transfers.isEmpty || Self.classifyCloud(current) == .failure else { throw AuthorityError.blocked }
        case .local, nil: break
        }
      }
      if kind == .silence {
        switch current.provider {
        case .local:
          guard current.expectedUnits == nil else { throw AuthorityError.blocked }
        case .byok:
          guard Self.classifyProvider(current) == .silence else { throw AuthorityError.blocked }
        case .cloud, nil:
          guard current.expectedUnits != nil, Self.classifyCloud(current) == .silence else { throw AuthorityError.blocked }
        }
      }
      guard current.state == .pending || (current.state == kind && current.verdictPayload == payload) else {
        throw AuthorityError.invalidState
      }
      state.takes[index].attempts[ordinal].state = kind
      state.takes[index].attempts[ordinal].verdictPayload = payload
      for attempt in state.takes[index].attempts {
        if attempt.state == .pending { break }
        if attempt.state == .success || attempt.state == .silence {
          state.takes[index].winnerOrdinal = attempt.ordinal
          state.takes[index].winnerVersion = UUID().uuidString
          break
        }
      }
      return state.takes[index].winnerOrdinal
    }
  }

  public struct Winner {
    public let ordinal: Int
    public let version: String
    public let payload: Data?
    public let silent: Bool
    public let historyAcknowledged: Bool
  }

  public func winner(takeID: String) throws -> Winner? {
    try journal.transaction { record, _ in
      guard let record else { throw AuthorityError.unknownTake }
      let state: State
      do { state = try JSONDecoder().decode(State.self, from: record.payload) }
      catch { throw AuthorityError.invalidState }
      try state.validate()
      guard let take = state.takes.first(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !take.cancelled, !state.covers(take) else { throw AuthorityError.blocked }
      guard let ordinal = take.winnerOrdinal, let version = take.winnerVersion else { return nil }
      let attempt = take.attempts[ordinal]
      return Winner(ordinal: ordinal, version: version, payload: attempt.verdictPayload,
                    silent: attempt.state == .silence, historyAcknowledged: take.historyAcknowledged)
    }
  }

  public func acknowledgeHistory(takeID: String, version: String) throws {
    try change { state in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      guard !state.takes[index].cancelled, !state.covers(state.takes[index]), state.takes[index].winnerVersion == version,
            state.takes[index].winnerOrdinal != nil else { throw AuthorityError.blocked }
      state.takes[index].historyAcknowledged = true
    }
  }

  public struct PasteboardBaseline {
    public let changeCount: Int
    public let continuity: String

    public init(changeCount: Int, continuity: String) {
      self.changeCount = changeCount
      self.continuity = continuity
    }
  }

  private static func initialDelivery(_ state: State, takeID: String, version: String,
                                      ownerIsCurrent: () throws -> Bool) throws -> (Int, Data) {
    guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
    let take = state.takes[index]
    guard !take.cancelled, !state.covers(take), state.ownsLatestCopy(take),
          take.winnerVersion == version, let winner = take.winnerOrdinal,
          take.attempts[winner].state == .success, TakeAuthority.mayDeliverInitially(take, winner), let payload = take.attempts[winner].verdictPayload,
          take.initialDeliveryClaimed != true,
          try ownerIsCurrent() else { throw AuthorityError.blocked }
    return (index, payload)
  }

  public func stageInitialDelivery(takeID: String, version: String,
                                   ownerIsCurrent: () throws -> Bool,
                                   stage: (Data) throws -> Void) throws {
    _ = try change(afterCommit: { payload in try stage(payload) }) { state -> Data in
      try Self.initialDelivery(state, takeID: takeID, version: version, ownerIsCurrent: ownerIsCurrent).1
    }
  }

  public func claimInitialDelivery(takeID: String, version: String,
                                   ownerIsCurrent: () throws -> Bool,
                                   deliver: (Data) throws -> Void) throws {
    _ = try change(afterCommit: { payload in try deliver(payload) }) { state -> Data in
      let (index, payload) = try Self.initialDelivery(state, takeID: takeID, version: version,
                                                       ownerIsCurrent: ownerIsCurrent)
      state.takes[index].initialDeliveryClaimed = true
      return payload
    }
  }

  public func claimInitialCopy(takeID: String, version: String,
                               ownerIsCurrent: () throws -> Bool,
                               write: (Data) throws -> Void) throws {
    _ = try change(afterCommit: { payload in try write(payload) }) { state -> Data in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), state.ownsLatestCopy(take),
            take.winnerVersion == version, let winner = take.winnerOrdinal,
            take.attempts[winner].state == .success, TakeAuthority.mayDeliverInitially(take, winner), let payload = take.attempts[winner].verdictPayload,
            take.initialCopyClaimed != true, take.deferredCopy == nil,
            try ownerIsCurrent() else { throw AuthorityError.blocked }
      state.takes[index].initialCopyClaimed = true
      return payload
    }
  }

  public func prepareDeferredCopy(takeID: String, version: String, baseline: PasteboardBaseline,
                                  ownerIsCurrent: () throws -> Bool = { true }) throws {
    try change { state in
      guard baseline.changeCount >= 0, !baseline.continuity.isEmpty,
            let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.invalidState }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), state.ownsLatestCopy(take),
            take.winnerVersion == version, let winner = take.winnerOrdinal,
            take.attempts[winner].state == .success, TakeAuthority.mayDeliverInitially(take, winner), take.initialCopyClaimed != true,
            take.deferredCopy == nil, try ownerIsCurrent() else { throw AuthorityError.blocked }
      state.takes[index].deferredCopy = DeferredCopy(winnerVersion: version, changeCount: baseline.changeCount,
                                                    continuity: baseline.continuity, claimed: false)
    }
  }

  public func claimDeferredCopy(takeID: String, version: String,
                                readBaseline: () throws -> PasteboardBaseline,
                                write: () throws -> Void) throws -> Bool {
    var wrote = false
    _ = try change(afterCommit: { expected in
      let current = try readBaseline()
      guard current.changeCount == expected.changeCount, current.continuity == expected.continuity else { return }
      try write()
      wrote = true
    }) { state -> DeferredCopy in
      guard let index = state.takes.firstIndex(where: { $0.id == takeID }) else { throw AuthorityError.unknownTake }
      let take = state.takes[index]
      guard !take.cancelled, !state.covers(take), state.ownsLatestCopy(take),
            take.winnerVersion == version, let winner = take.winnerOrdinal, TakeAuthority.mayDeliverInitially(take, winner),
            var copy = take.deferredCopy,
            copy.winnerVersion == version, !copy.claimed else { throw AuthorityError.blocked }
      copy.claimed = true
      state.takes[index].deferredCopy = copy
      return copy
    }
    return wrote
  }

  private func change<T>(afterCommit: (T) throws -> Void = { _ in }, _ body: (inout State) throws -> T) throws -> T {
    try journal.transaction(afterCommit: afterCommit) { record, save in
      var state: State
      if let record {
        do { state = try JSONDecoder().decode(State.self, from: record.payload) }
        catch { throw AuthorityError.invalidState }
      } else {
        state = .empty
      }
      try state.validate()
      let result = try body(&state)
      try state.validate()
      try save(JSONEncoder().encode(state))
      return result
    }
  }
}
