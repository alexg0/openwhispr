import Foundation

private final class RefusedSyncDefaults: UserDefaults {
  override func synchronize() -> Bool { false }
}

private final class RefusedWriteDefaults: UserDefaults {
  var refusedKey = ""
  override func set(_ value: Any?, forKey key: String) {
    if key != refusedKey { super.set(value, forKey: key) }
  }
}

@main
struct ProviderAdmissionTests {
  static func main() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let authority = TakeAuthority(journal: TakeJournal(directory: directory))
    let transport = ProviderRequestTransport()
    let baseURL = ProcessInfo.processInfo.environment["PROVIDER_ADMISSION_TEST_URL"]!

    func request(_ path: String, admit: (_ resume: () -> Void) throws -> Void) -> Result<ProviderTransportResponse, ProviderTransportError> {
      let completed = DispatchSemaphore(value: 0)
      var outcome: Result<ProviderTransportResponse, ProviderTransportError>?
      transport.request(requestId: path, url: URL(string: "\(baseURL)/\(path)")!, method: "POST",
                        headers: [:], body: Data("recording".utf8), bodyFileURL: nil, timeout: 5,
                        admit: admit) { result in outcome = result; completed.signal() }
      precondition(completed.wait(timeout: .now() + 10) == .success, "Provider admission did not settle")
      return outcome!
    }
    func denied(_ outcome: Result<ProviderTransportResponse, ProviderTransportError>, _ message: String) {
      if case .failure(.admissionDenied) = outcome { return }
      preconditionFailure(message)
    }
    _ = try authority.createTake(id: "provider-unmanifested")
    try authority.bindAttemptProvider(takeID: "provider-unmanifested", ordinal: 0, provider: .byok)
    denied(request("unmanifested", admit: { resume in
      try authority.admit(takeID: "provider-unmanifested", ordinal: 0, transferID: "provider-unmanifested-transfer", unit: "whole", resume: resume)
    }), "An unmanifested provider request was admitted")

    _ = try authority.createTake(id: "provider-cleared")
    try authority.bindAttemptProvider(takeID: "provider-cleared", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-cleared", ordinal: 0, units: ["whole"])
    _ = try authority.createTake(id: "provider-no-original")
    try authority.bindAttemptProvider(takeID: "provider-no-original", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-no-original", ordinal: 0, units: ["whole"])
    let noOriginal = GuardedProviderRequest(authority: authority, takeID: "provider-no-original", ordinal: 0,
                                            transferID: "provider-no-original-transfer", unit: "whole") {
      throw NSError(domain: "ProviderRecovery", code: 1)
    }
    denied(request("no-original", admit: { resume in try noOriginal.admit(resume) }), "A provider request started without its original")
    _ = try authority.createTake(id: "provider-refused-sync")
    try authority.bindAttemptProvider(takeID: "provider-refused-sync", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-refused-sync", ordinal: 0, units: ["whole"])
    let originalAudio = directory.appendingPathComponent("original.wav")
    try Data("recording".utf8).write(to: originalAudio)
    let snapshot: [String: Any] = ["version": 1, "jobId": "provider-refused-sync", "requestContext": "keyboard",
                                   "route": ["provider": "byok", "inferenceRoute": ["mode": "providers", "scope": "dictation", "providerId": "custom", "modelId": "speech-model", "endpoint": baseURL]]]
    let snapshotJSON = String(data: try JSONSerialization.data(withJSONObject: snapshot), encoding: .utf8)!
    let suitePrefix = ProcessInfo.processInfo.environment["PROVIDER_ADMISSION_TEST_ID"]!
    let refusedSyncSuite = "\(suitePrefix).sync"
    let refusingDefaults = RefusedSyncDefaults(suiteName: refusedSyncSuite)!
    defer { refusingDefaults.removePersistentDomain(forName: refusedSyncSuite) }
    let refusedSync = GuardedProviderRequest(authority: authority, takeID: "provider-refused-sync", ordinal: 0,
                                             transferID: "provider-refused-sync-transfer", unit: "whole") {
      try ProviderRecoveryStore.savePending(snapshotJSON: snapshotJSON, audioUri: originalAudio.path, in: refusingDefaults)
    }
    denied(request("refused-sync", admit: { resume in try refusedSync.admit(resume) }), "A provider request ran after recovery synchronization failed")
    for (suffix, refusedKey) in [("route", "keyboard_upload_route.provider-refused-sync"),
                                 ("audio", "keyboard_upload_audio.provider-refused-sync"),
                                 ("index", "provider_pending_jobs")] {
      let takeID = "provider-refused-\(suffix)"
      _ = try authority.createTake(id: takeID)
      try authority.bindAttemptProvider(takeID: takeID, ordinal: 0, provider: .byok)
      try authority.declareUnits(takeID: takeID, ordinal: 0, units: ["whole"])
      var changedSnapshot = snapshot
      changedSnapshot["jobId"] = takeID
      let changedJSON = String(data: try JSONSerialization.data(withJSONObject: changedSnapshot), encoding: .utf8)!
      let suite = "\(suitePrefix).\(suffix)"
      let refusingWrite = RefusedWriteDefaults(suiteName: suite)!
      defer { refusingWrite.removePersistentDomain(forName: suite) }
      refusingWrite.refusedKey = refusedKey.replacingOccurrences(of: "provider-refused-sync", with: takeID)
      let guardedWrite = GuardedProviderRequest(authority: authority, takeID: takeID, ordinal: 0,
                                                transferID: "\(takeID)-transfer", unit: "whole") {
        try ProviderRecoveryStore.savePending(snapshotJSON: changedJSON, audioUri: originalAudio.path, in: refusingWrite)
      }
      denied(request("refused-\(suffix)", admit: { resume in try guardedWrite.admit(resume) }), "A provider request ran after its recovery \(suffix) write failed")
    }
    try authority.clear(verifiedActiveTakeID: nil)
    denied(request("cleared", admit: { resume in
      try authority.admit(takeID: "provider-cleared", ordinal: 0, transferID: "provider-cleared-transfer", unit: "whole", resume: resume)
    }), "A cleared provider request was admitted")

    _ = try authority.createTake(id: "provider-live")
    try authority.bindAttemptProvider(takeID: "provider-live", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-live", ordinal: 0, units: ["whole"])
    let preserved = directory.appendingPathComponent("provider-original")
    let guarded = GuardedProviderRequest(authority: authority, takeID: "provider-live", ordinal: 0,
                                         transferID: "provider-live-transfer", unit: "whole") {
      try Data("original audio".utf8).write(to: preserved)
    }
    let success = request("allowed", admit: { resume in try guarded.admit(resume) })
    precondition(FileManager.default.fileExists(atPath: preserved.path), "Provider request ran without preserving its original")
    guard case .success(let response) = success, response.status == 200 else { preconditionFailure("A valid provider request did not run") }
    do {
      try GuardedProviderCompletion.retain(success, authority: authority, takeID: "provider-live", ordinal: 0, transferID: "missing-transfer")
      preconditionFailure("A provider completion attached to a different transfer")
    } catch TakeAuthority.AuthorityError.invalidState {}
    do {
      try guarded.retain(success)
      try guarded.retain(success)
    } catch {
      preconditionFailure("Provider completion did not survive under its exact transfer")
    }
    let reopened = TakeAuthority(journal: TakeJournal(directory: directory))
    guard let stored = try reopened.completion(takeID: "provider-live", ordinal: 0, transferID: "provider-live-transfer") else {
      preconditionFailure("Provider completion did not survive under its exact transfer")
    }
    let decoded = try JSONDecoder().decode(GuardedProviderCompletion.self, from: stored)
    precondition(decoded.version == 1 && decoded.status == 200 && decoded.body == "{\"text\":\"hello\"}" && decoded.errorCode == nil,
                 "Provider completion did not survive under its exact transfer")
    do {
      try GuardedProviderCompletion.retain(.failure(.network), authority: reopened, takeID: "provider-live", ordinal: 0, transferID: "provider-live-transfer")
      preconditionFailure("A conflicting provider completion replaced the original")
    } catch TakeAuthority.AuthorityError.invalidState {}
    denied(request("duplicate", admit: { resume in
      try authority.admit(takeID: "provider-live", ordinal: 0, transferID: "provider-live-transfer", unit: "whole", resume: resume)
    }), "A duplicate provider transfer was admitted")
    denied(request("no-resume", admit: { _ in }), "A gate that omitted resume did not fail closed")
    let bodyFile = directory.appendingPathComponent("provider-body")
    try Data("recording".utf8).write(to: bodyFile)
    let fileDone = DispatchSemaphore(value: 0)
    var fileResult: Result<ProviderTransportResponse, ProviderTransportError>?
    transport.request(requestId: "blocked-file", url: URL(string: "\(baseURL)/blocked-file")!, method: "POST",
                      headers: [:], body: nil, bodyFileURL: bodyFile, timeout: 5,
                      admit: { _ in throw ProviderTransportError.admissionDenied }) { result in
      fileResult = result
      fileDone.signal()
    }
    precondition(fileDone.wait(timeout: .now() + 10) == .success, "Blocked provider file did not settle")
    denied(fileResult!, "A blocked provider file request was admitted")
    precondition(!FileManager.default.fileExists(atPath: bodyFile.path), "Blocked provider body was not removed")
    let uncertainDone = DispatchSemaphore(value: 0)
    var uncertain: Result<ProviderTransportResponse, ProviderTransportError>?
    transport.request(requestId: "started-before-error", url: URL(string: "\(baseURL)/started-before-error")!,
                      method: "POST", headers: [:], body: Data("recording".utf8), bodyFileURL: nil, timeout: 5,
                      admit: { resume in
      resume()
      throw NSError(domain: "test-gate", code: 1)
    }) { result in uncertain = result; uncertainDone.signal() }
    _ = request("release", admit: { resume in resume() })
    precondition(uncertainDone.wait(timeout: .now() + 10) == .success, "Started provider request did not settle")
    guard case .success(let delivered) = uncertain, delivered.status == 200 else {
      preconditionFailure("A started request was falsely reported as not admitted")
    }
    _ = try authority.createTake(id: "provider-failed")
    try authority.bindAttemptProvider(takeID: "provider-failed", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-failed", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-failed", ordinal: 0, transferID: "provider-failed-transfer", unit: "whole") {}
    try GuardedProviderCompletion.retain(.failure(.network), authority: authority, takeID: "provider-failed", ordinal: 0, transferID: "provider-failed-transfer")
    let failureData = try reopened.completion(takeID: "provider-failed", ordinal: 0, transferID: "provider-failed-transfer")!
    let failure = try JSONDecoder().decode(GuardedProviderCompletion.self, from: failureData)
    precondition(failure.errorCode == "PROVIDER_NETWORK_ERROR" && failure.body == nil, "Provider transport failure was not retained safely")
    do {
      try authority.admit(takeID: "provider-failed", ordinal: 0, transferID: "provider-retry", unit: "whole") {}
      preconditionFailure("A provider transport error was resent without a classified response")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-auth")
    try authority.bindAttemptProvider(takeID: "provider-auth", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-auth", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-auth", ordinal: 0, transferID: "provider-auth-first", unit: "whole") {}
    let unauthorized = ProviderTransportResponse(status: 401, body: "", url: "https://provider.example", headers: [:], promptUnsupported: false)
    try GuardedProviderCompletion.retain(.success(unauthorized), authority: authority, takeID: "provider-auth", ordinal: 0, transferID: "provider-auth-first")
    do {
      try authority.admit(takeID: "provider-auth", ordinal: 0, transferID: "provider-after-auth", unit: "whole") {}
      preconditionFailure("An authentication refusal was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-server-error")
    try authority.bindAttemptProvider(takeID: "provider-server-error", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-server-error", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-server-error", ordinal: 0, transferID: "provider-server-1", unit: "whole") {}
    let unavailable = ProviderTransportResponse(status: 503, body: "", url: "https://provider.example", headers: [:], promptUnsupported: false)
    try GuardedProviderCompletion.retain(.success(unavailable), authority: authority, takeID: "provider-server-error", ordinal: 0, transferID: "provider-server-1")
    do {
      try authority.admit(takeID: "provider-server-error", ordinal: 0, transferID: "provider-server-2", unit: "whole") {}
    } catch {
      preconditionFailure("A provider server error could not retry")
    }
    let unsupported = ProviderTransportResponse(status: 501, body: "", url: "https://provider.example", headers: [:], promptUnsupported: false)
    try GuardedProviderCompletion.retain(.success(unsupported), authority: authority, takeID: "provider-server-error", ordinal: 0, transferID: "provider-server-2")
    do {
      try authority.admit(takeID: "provider-server-error", ordinal: 0, transferID: "provider-after-501", unit: "whole") {}
      preconditionFailure("A provider 501 was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    // A custom server that refuses the dictionary prompt answers with a classified 422; that unit's first
    // transfer is answered once with a prompt-less transfer, and nothing after it is.
    _ = try authority.createTake(id: "provider-prompt")
    try authority.bindAttemptProvider(takeID: "provider-prompt", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-prompt", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-1", unit: "whole") {}
    let promptRefusal = ProviderTransportResponse(status: 422, body: "", url: "https://provider.example", headers: [:], promptUnsupported: true)
    try GuardedProviderCompletion.retain(.success(promptRefusal), authority: authority, takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-1")
    let promptData = try reopened.completion(takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-1")!
    let promptRetained = try JSONDecoder().decode(GuardedProviderCompletion.self, from: promptData)
    precondition(promptRetained.promptUnsupported == true, "The classified prompt refusal was not retained")
    do {
      try authority.admit(takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-2", unit: "whole") {}
    } catch {
      preconditionFailure("A classified prompt refusal could not retry without the prompt")
    }
    try GuardedProviderCompletion.retain(.success(promptRefusal), authority: authority, takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-2")
    do {
      try authority.admit(takeID: "provider-prompt", ordinal: 0, transferID: "provider-prompt-3", unit: "whole") {}
      preconditionFailure("A second prompt refusal was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-plain-422")
    try authority.bindAttemptProvider(takeID: "provider-plain-422", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-plain-422", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-plain-422", ordinal: 0, transferID: "provider-plain-1", unit: "whole") {}
    let plainRefusal = ProviderTransportResponse(status: 422, body: "", url: "https://provider.example", headers: [:], promptUnsupported: false)
    try GuardedProviderCompletion.retain(.success(plainRefusal), authority: authority, takeID: "provider-plain-422", ordinal: 0, transferID: "provider-plain-1")
    do {
      try authority.admit(takeID: "provider-plain-422", ordinal: 0, transferID: "provider-plain-2", unit: "whole") {}
      preconditionFailure("An unclassified 422 was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-cancelled")
    try authority.bindAttemptProvider(takeID: "provider-cancelled", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-cancelled", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-cancelled", ordinal: 0, transferID: "provider-cancelled-1", unit: "whole") {}
    try GuardedProviderCompletion.retain(.failure(.cancelled), authority: authority, takeID: "provider-cancelled", ordinal: 0, transferID: "provider-cancelled-1")
    do {
      try authority.admit(takeID: "provider-cancelled", ordinal: 0, transferID: "provider-cancelled-2", unit: "whole") {}
      preconditionFailure("A cancelled provider request was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-malformed")
    try authority.bindAttemptProvider(takeID: "provider-malformed", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-malformed", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-malformed", ordinal: 0, transferID: "provider-malformed-1", unit: "whole") {}
    try authority.retainCompletion(takeID: "provider-malformed", ordinal: 0, transferID: "provider-malformed-1",
                                   completion: Data("{\"version\":1,\"status\":503,\"errorCode\":\"PROVIDER_NETWORK_ERROR\"}".utf8))
    do {
      try authority.admit(takeID: "provider-malformed", ordinal: 0, transferID: "provider-malformed-2", unit: "whole") {}
      preconditionFailure("A malformed provider completion was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-future-format")
    try authority.bindAttemptProvider(takeID: "provider-future-format", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-future-format", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-future-format", ordinal: 0, transferID: "provider-future-1", unit: "whole") {}
    try authority.retainCompletion(takeID: "provider-future-format", ordinal: 0, transferID: "provider-future-1",
                                   completion: Data("{\"version\":2,\"status\":503}".utf8))
    do {
      try authority.admit(takeID: "provider-future-format", ordinal: 0, transferID: "provider-future-2", unit: "whole") {}
      preconditionFailure("An unknown provider completion format was retried")
    } catch TakeAuthority.AuthorityError.duplicateTransfer {}
    _ = try authority.createTake(id: "provider-late")
    try authority.bindAttemptProvider(takeID: "provider-late", ordinal: 0, provider: .byok)
    try authority.declareUnits(takeID: "provider-late", ordinal: 0, units: ["whole"])
    try authority.admit(takeID: "provider-late", ordinal: 0, transferID: "provider-late-transfer", unit: "whole") {}
    try authority.clear(verifiedActiveTakeID: nil)
    do {
      try GuardedProviderCompletion.retain(.success(response), authority: authority, takeID: "provider-late", ordinal: 0, transferID: "provider-late-transfer")
      preconditionFailure("A Clear-covered provider completion was retained")
    } catch TakeAuthority.AuthorityError.blocked {}
    print("PASS: provider admission refuses blocked resumes and permits a valid request")
  }
}
