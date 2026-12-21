import ObjectiveC

// The network/OS callback boundary is controlled; the app delegate, module
// lifecycle and upload delegate below are the unchanged production types.
private enum RecoveryTestEnvironment {
  static let session = URLSession(configuration: .ephemeral)
  static var configurations: [URLSessionConfiguration] = []
  static var delegates: [URLSessionDelegate] = []
  static let bundleIdentifier = "com.openwhispr.recovery-tests.\(ProcessInfo.processInfo.environment["BACKGROUND_RECOVERY_TEST_ID"]!)"
  static var container = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

  static func install() {
    try! FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
    let containerMethod = class_getInstanceMethod(FileManager.self, NSSelectorFromString("containerURLForSecurityApplicationGroupIdentifier:"))!
    let containerURL: @convention(block) (AnyObject, NSString) -> NSURL? = { _, _ in container as NSURL }
    method_setImplementation(containerMethod, imp_implementationWithBlock(containerURL))
    let sessionMethod = class_getClassMethod(
      URLSession.self, NSSelectorFromString("sessionWithConfiguration:delegate:delegateQueue:")
    )!
    // Initialize before intercepting the factory so the replacement cannot recurse.
    _ = session
    let createSession: @convention(block) (AnyObject, URLSessionConfiguration, URLSessionDelegate?, OperationQueue?) -> URLSession = {
      _, configuration, delegate, _ in
      configurations.append(configuration)
      delegates.append(delegate!)
      return session
    }
    method_setImplementation(sessionMethod, imp_implementationWithBlock(createSession))

    // Never read or write the real app's shared preferences or Darwin notifications.
    let identifierMethod = class_getInstanceMethod(Bundle.self, #selector(getter: Bundle.bundleIdentifier))!
    let identifier: @convention(block) (AnyObject) -> String = { _ in bundleIdentifier }
    method_setImplementation(identifierMethod, imp_implementationWithBlock(identifier))
  }

  static func finishEvents() {
    let delegate = delegates.first!
    delegate.urlSessionDidFinishEvents?(forBackgroundURLSession: session)
    // The production delegate dispatches completion to the main queue.
    var drained = false
    DispatchQueue.main.async { drained = true }
    let deadline = Date().addingTimeInterval(2)
    while !drained && Date() < deadline {
      RunLoop.main.run(mode: .default, before: deadline)
    }
    precondition(drained, "Main queue did not drain")
  }

  static func deliver(_ json: String, jobId: String?) {
    let task = session.dataTask(with: URL(string: "https://example.invalid/transcription")!)
    task.taskDescription = jobId
    let delegate = delegates.first as! URLSessionDataDelegate
    delegate.urlSession?(session, dataTask: task, didReceive: Data(json.utf8))
    delegate.urlSession?(session, task: task, didCompleteWithError: nil)
  }
}

@main
private struct BackgroundUploadRecoveryTests {
  static func main() {
    RecoveryTestEnvironment.install()
    let defaults = UserDefaults(suiteName: "group.\(RecoveryTestEnvironment.bundleIdentifier)")!
    defaults.removePersistentDomain(forName: "group.\(RecoveryTestEnvironment.bundleIdentifier)")
    defer {
      defaults.removePersistentDomain(forName: "group.\(RecoveryTestEnvironment.bundleIdentifier)")
      RecoveryTestEnvironment.session.invalidateAndCancel()
      try? FileManager.default.removeItem(at: RecoveryTestEnvironment.container)
    }
    let subscriber: UIApplicationDelegate = AppDelegate()
    let selector = #selector(UIApplicationDelegate.application(_:handleEventsForBackgroundURLSession:completionHandler:))
    precondition(subscriber.responds(to: selector), "UIKit must be able to dispatch the background session callback")
    var completions = 0
    var completionOnMainThread = false

    var unrelatedCompletions = 0
    subscriber.application?(
      UIApplication.shared, handleEventsForBackgroundURLSession: "another-module",
      completionHandler: { unrelatedCompletions += 1 }
    )
    precondition(RecoveryTestEnvironment.configurations.isEmpty, "An unrelated session must not start the uploader")
    precondition(ExpoAppDelegate.backgroundCallbacks.count == 1)
    precondition(ExpoAppDelegate.backgroundCallbacks[0].identifier == "another-module")
    precondition(unrelatedCompletions == 0, "Let the owning Expo subscriber finish unrelated work")
    ExpoAppDelegate.backgroundCallbacks[0].completion()
    precondition(unrelatedCompletions == 1)
    ExpoAppDelegate.backgroundCallbacks.removeAll()

    let foregroundFirst = CommandLine.arguments[1] == "foreground-first"
    var module: BackgroundUploaderModule?
    if foregroundFirst {
      module = BackgroundUploaderModule()
      module!.definition().forEach { $0.onCreate?() }
    }
    subscriber.application?(
      UIApplication.shared, handleEventsForBackgroundURLSession: "com.openwhispr.background-uploader",
      completionHandler: {
        completions += 1
        completionOnMainThread = Thread.isMainThread
      }
    )
    precondition(
      RecoveryTestEnvironment.configurations.count == 1,
      "A background relaunch must reconnect the upload session before a scene or React Native module exists"
    )
    precondition(ExpoAppDelegate.backgroundCallbacks.isEmpty, "Our session must bypass Expo subscribers that cannot drain it")
    precondition(completions == 0, "Do not complete before the session's pending results are delivered")
    let configuration = RecoveryTestEnvironment.configurations[0]
    precondition(configuration.identifier == "com.openwhispr.background-uploader")
    precondition(configuration.sessionSendsLaunchEvents && !configuration.isDiscretionary)
    precondition(configuration.waitsForConnectivity && configuration.allowsCellularAccess)
    precondition(configuration.timeoutIntervalForRequest == 45 && configuration.timeoutIntervalForResource == 60)

    defaults.set("recovered-job", forKey: "keyboard_recording_job_id")
    defaults.set("transcribing", forKey: "keyboard_transcription_status")
    RecoveryTestEnvironment.deliver("{\"text\":\"Recovered dictation\"}", jobId: "recovered-job")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Recovered dictation")
    precondition(defaults.string(forKey: "keyboard_pending_transcript_job_id") == "recovered-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == "Recovered dictation")
    precondition(defaults.string(forKey: "keyboard_transcription_status") == "ready")
    RecoveryTestEnvironment.deliver("{\"text\":\"Must not be delivered\"}", jobId: "openwhispr-guarded-v1:{invalid")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Recovered dictation",
                 "An unreadable guarded identity must never enter legacy recovery")
    let authority = TakeAuthority(journal: TakeJournal(directory: RecoveryTestEnvironment.container))
    _ = try! authority.createTake(id: "guarded-recovery")
    try! authority.declareUnits(takeID: "guarded-recovery", ordinal: 0, units: ["whole"])
    try! authority.admit(takeID: "guarded-recovery", ordinal: 0, transferID: "whole-upload", unit: "whole") {}
    let identity = GuardedUploadIdentity(takeID: "guarded-recovery", ordinal: 0, transferID: "whole-upload")
    RecoveryTestEnvironment.deliver("{\"text\":\"Recovered guarded text\"}", jobId: identity.description!)
    let retained = try! TakeAuthority(journal: TakeJournal(directory: RecoveryTestEnvironment.container))
      .completion(takeID: "guarded-recovery", ordinal: 0, transferID: "whole-upload")!
    let retainedJSON = try! JSONSerialization.jsonObject(with: retained) as! [String: Any]
    precondition(Data(base64Encoded: retainedJSON["body"] as! String) == Data("{\"text\":\"Recovered guarded text\"}".utf8))
    precondition(try! authority.classifyCloud(takeID: "guarded-recovery", ordinal: 0) == .unclassified,
                 "A callback without an HTTP response is not a success or silence")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Recovered dictation",
                 "A guarded completion must not enter legacy recovery")
    RecoveryTestEnvironment.deliver("{\"text\":\"Recovered guarded text\"}", jobId: identity.description!)
    let replay = try! authority.completion(takeID: "guarded-recovery", ordinal: 0, transferID: "whole-upload")
    precondition(replay == retained, "A duplicate callback must retain the same transfer completion")
    try! authority.clear(verifiedActiveTakeID: nil)
    RecoveryTestEnvironment.deliver("{\"text\":\"Covered result\"}", jobId: identity.description!)
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Recovered dictation",
                 "A completion covered by Clear must not reach legacy recovery")
    RecoveryTestEnvironment.finishEvents()
    precondition(completions == 1 && completionOnMainThread, "Finish the system callback once, on the main thread")
    RecoveryTestEnvironment.finishEvents()
    precondition(completions == 1, "A duplicate finish event must not invoke the callback again")

    if module == nil {
      module = BackgroundUploaderModule()
      module!.definition().forEach { $0.onCreate?() }
    }
    let reloadedModule = BackgroundUploaderModule()
    let reloadedDefinition = reloadedModule.definition()
    let capabilities = reloadedDefinition.filter { $0.name == "supportsGuardedProvider" }
    let providerGuardEnabled = try? capabilities.first?.invoke?() as? Bool
    precondition(capabilities.count == 1 && providerGuardEnabled == true, "Guarded provider capability is unavailable")
    reloadedDefinition.forEach { $0.onCreate?() }
    precondition(RecoveryTestEnvironment.configurations.count == 1, "Foreground startup and module reload must reuse the recovery session")

    let audio = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
    try! Data("recording".utf8).write(to: audio)
    defer { try? FileManager.default.removeItem(at: audio) }
    var guarded = UploadRequest()
    guarded.url = "http://127.0.0.1:9/transcribe"
    guarded.fileUri = audio.path
    guarded.guardedTakeId = "keyboard-take-42"
    var rejection: String?
    module!.startUpload(request: guarded, promise: Promise(resolve: { _ in
      preconditionFailure("An incomplete guard sent an upload")
    }, reject: { code, _ in rejection = code }))
    precondition(rejection == "BG_UPLOAD_GUARD_UNAVAILABLE", "An incomplete guard must reject before resume")
    let endpoint = ProcessInfo.processInfo.environment["BACKGROUND_RECOVERY_TEST_URL"]!
    _ = try! authority.createTake(id: "no-manifest")
    var unmanifested = UploadRequest()
    unmanifested.url = endpoint
    unmanifested.fileUri = audio.path
    unmanifested.guardedTakeId = "no-manifest"
    unmanifested.guardedAttempt = 0
    unmanifested.guardedTransferId = "unmanifested-transfer"
    unmanifested.guardedUnit = "whole"
    var blockedByManifest: String?
    module!.startUpload(request: unmanifested, promise: Promise(resolve: { _ in
      preconditionFailure("An unmanifested upload was sent")
    }, reject: { code, _ in blockedByManifest = code }))
    precondition(blockedByManifest == "BG_UPLOAD_GUARD_UNAVAILABLE")

    _ = try! authority.createTake(id: "covered-upload")
    try! authority.declareUnits(takeID: "covered-upload", ordinal: 0, units: ["whole"])
    _ = try! authority.createTake(id: "provider-covered")
    try! authority.bindAttemptProvider(takeID: "provider-covered", ordinal: 0, provider: .byok)
    try! authority.declareUnits(takeID: "provider-covered", ordinal: 0, units: ["whole"])
    try! authority.clear(verifiedActiveTakeID: nil)
    var covered = unmanifested
    covered.guardedTakeId = "covered-upload"
    covered.guardedTransferId = "covered-transfer"
    var blockedByClear: String?
    module!.startUpload(request: covered, promise: Promise(resolve: { _ in
      preconditionFailure("A cleared upload was sent")
    }, reject: { code, _ in blockedByClear = code }))
    precondition(blockedByClear == "BG_UPLOAD_GUARD_UNAVAILABLE")

    var incompleteProvider = ProviderRequest()
    incompleteProvider.url = endpoint
    incompleteProvider.guardedTakeId = "provider-incomplete"
    var incompleteProviderError: String?
    module!.startProviderRequest(request: incompleteProvider, promise: Promise(resolve: { _ in
      preconditionFailure("An incomplete provider guard sent a request")
    }, reject: { code, _ in incompleteProviderError = code }))
    precondition(incompleteProviderError == "PROVIDER_ADMISSION_DENIED")
    _ = try! authority.createTake(id: "provider-unmanifested")
    try! authority.bindAttemptProvider(takeID: "provider-unmanifested", ordinal: 0, provider: .byok)
    let snapshot: [String: Any] = ["version": 1, "jobId": "provider-unmanifested", "requestContext": "keyboard",
                                   "route": ["provider": "byok", "inferenceRoute": ["mode": "providers", "scope": "dictation", "providerId": "custom", "modelId": "speech-model", "endpoint": endpoint]]]
    var provider = ProviderRequest()
    provider.requestId = "provider-request"
    provider.url = endpoint
    provider.fileUri = audio.path
    provider.routeSnapshot = String(data: try! JSONSerialization.data(withJSONObject: snapshot), encoding: .utf8)!
    provider.guardedTakeId = "provider-unmanifested"
    provider.guardedAttempt = 0
    provider.guardedTransferId = "provider-unmanifested-transfer"
    provider.guardedUnit = "whole"
    var mismatched = provider
    mismatched.guardedTakeId = "different-take"
    var mismatchError: String?
    module!.startProviderRequest(request: mismatched, promise: Promise(resolve: { _ in
      preconditionFailure("A provider request bound another take's recovery snapshot")
    }, reject: { code, _ in mismatchError = code }))
    precondition(mismatchError == "PROVIDER_ADMISSION_DENIED", "A provider recovery snapshot must match its take")
    var providerError: String?
    module!.startProviderRequest(request: provider, promise: Promise(resolve: { _ in
      preconditionFailure("An unmanifested provider request was sent")
    }, reject: { code, _ in DispatchQueue.main.async { providerError = code } }))
    let deadline = Date().addingTimeInterval(5)
    while providerError == nil && Date() < deadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    precondition(providerError == "PROVIDER_ADMISSION_DENIED", "An unmanifested provider request must be rejected")
    precondition(defaults.string(forKey: "keyboard_upload_route.provider-unmanifested") == nil,
                 "A refused provider request must not restore a recovery snapshot")
    var coveredSnapshot = snapshot
    coveredSnapshot["jobId"] = "provider-covered"
    provider.routeSnapshot = String(data: try! JSONSerialization.data(withJSONObject: coveredSnapshot), encoding: .utf8)!
    provider.guardedTakeId = "provider-covered"
    provider.guardedTransferId = "provider-covered-transfer"
    provider.requestId = "provider-covered-request"
    var providerClearError: String?
    module!.startProviderRequest(request: provider, promise: Promise(resolve: { _ in
      preconditionFailure("A cleared provider request was sent")
    }, reject: { code, _ in DispatchQueue.main.async { providerClearError = code } }))
    let clearDeadline = Date().addingTimeInterval(5)
    while providerClearError == nil && Date() < clearDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    precondition(providerClearError == "PROVIDER_ADMISSION_DENIED", "A cleared provider request must be rejected")
    precondition(defaults.string(forKey: "keyboard_upload_route.provider-covered") == nil,
                 "A cleared provider request must not restore a recovery snapshot")
    _ = try! authority.createTake(id: "provider-valid")
    try! authority.bindAttemptProvider(takeID: "provider-valid", ordinal: 0, provider: .byok)
    try! authority.declareUnits(takeID: "provider-valid", ordinal: 0, units: ["whole"])
    let providerEndpoint = endpoint.replacingOccurrences(of: "/transcribe", with: "/provider-allowed")
    let validSnapshot: [String: Any] = ["version": 1, "jobId": "provider-valid", "requestContext": "keyboard",
                                        "route": ["provider": "byok", "inferenceRoute": ["mode": "providers", "scope": "dictation", "providerId": "custom", "modelId": "speech-model", "endpoint": providerEndpoint]]]
    provider.url = providerEndpoint
    provider.routeSnapshot = String(data: try! JSONSerialization.data(withJSONObject: validSnapshot), encoding: .utf8)!
    provider.guardedTakeId = "provider-valid"
    provider.guardedTransferId = "provider-valid-transfer"
    provider.requestId = "provider-valid-request"
    var providerResult: [String: Any]?
    var providerValidError: String?
    module!.startProviderRequest(request: provider, promise: Promise(resolve: { value in
      DispatchQueue.main.async { providerResult = value as? [String: Any] }
    }, reject: { code, _ in DispatchQueue.main.async { providerValidError = code } }))
    let validDeadline = Date().addingTimeInterval(5)
    while providerResult == nil && providerValidError == nil && Date() < validDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    precondition(providerValidError == nil && providerResult?["body"] as? String == "{\"text\":\"Provider transcript\"}",
                 "A valid provider request must return its response; error=\(providerValidError ?? "none") body=\(providerResult?["body"] as? String ?? "none")")
    guard let providerCompletion = try! authority.completion(takeID: "provider-valid", ordinal: 0, transferID: "provider-valid-transfer") else {
      preconditionFailure("A provider response must be retained under its transfer before delivery")
    }
    let retainedProvider = try! JSONDecoder().decode(GuardedProviderCompletion.self, from: providerCompletion)
    let providerAttempts = try! TakeAuthority(journal: TakeJournal(directory: RecoveryTestEnvironment.container)).recoveryAttempts(takeID: "provider-valid")
    precondition(providerAttempts[0].transfers[0].purpose == .providerTranscribe,
                 "The provider transfer must retain its processing purpose after reopening")
    precondition(retainedProvider.status == 200 && retainedProvider.body == "{\"text\":\"Provider transcript\"}",
                 "The retained provider response must match what the server sent")
    precondition(defaults.string(forKey: "keyboard_upload_route.provider-valid") != nil,
                 "A provider request must preserve its original before resume")
    precondition(defaults.string(forKey: "keyboard_provider_result.provider-valid") == nil,
                 "A guarded response must not bypass settlement through legacy recovery")

    _ = try! authority.createTake(id: "provider-in-flight")
    try! authority.bindAttemptProvider(takeID: "provider-in-flight", ordinal: 0, provider: .byok)
    try! authority.declareUnits(takeID: "provider-in-flight", ordinal: 0, units: ["whole"])
    let lateEndpoint = endpoint.replacingOccurrences(of: "/transcribe", with: "/provider-late")
    let lateSnapshot: [String: Any] = ["version": 1, "jobId": "provider-in-flight", "requestContext": "keyboard",
                                       "route": ["provider": "byok", "inferenceRoute": ["mode": "providers", "scope": "dictation", "providerId": "custom", "modelId": "speech-model", "endpoint": lateEndpoint]]]
    provider.url = lateEndpoint
    provider.routeSnapshot = String(data: try! JSONSerialization.data(withJSONObject: lateSnapshot), encoding: .utf8)!
    provider.guardedTakeId = "provider-in-flight"
    provider.guardedTransferId = "provider-in-flight-transfer"
    provider.requestId = "provider-in-flight-request"
    var lateError: String?
    module!.startProviderRequest(request: provider, promise: Promise(resolve: { _ in
      preconditionFailure("A provider result covered in flight reached its caller")
    }, reject: { code, _ in DispatchQueue.main.async { lateError = code } }))
    let readyURL = URL(string: endpoint.replacingOccurrences(of: "/transcribe", with: "/provider-ready"))!
    let readyDeadline = Date().addingTimeInterval(5)
    var serverStarted = false
    while !serverStarted && Date() < readyDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      serverStarted = (try? String(contentsOf: readyURL, encoding: .utf8)) == "1"
    }
    precondition(serverStarted, "The in-flight provider request must reach the server before Clear")
    try! authority.clear(verifiedActiveTakeID: nil)
    let releaseURL = URL(string: endpoint.replacingOccurrences(of: "/transcribe", with: "/provider-release"))!
    precondition((try? String(contentsOf: releaseURL, encoding: .utf8)) == "released")
    let lateDeadline = Date().addingTimeInterval(5)
    while lateError == nil && Date() < lateDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    precondition(lateError == "PROVIDER_ADMISSION_DENIED", "A provider response after Clear must be withheld")
    var legacyProvider = provider
    legacyProvider.guardedTakeId = nil
    legacyProvider.guardedAttempt = nil
    legacyProvider.guardedTransferId = nil
    legacyProvider.guardedUnit = nil
    var lateLegacyError: String?
    module!.startProviderRequest(request: legacyProvider, promise: Promise(resolve: { _ in
      preconditionFailure("A legacy provider request after Clear was accepted")
    }, reject: { code, _ in lateLegacyError = code }))
    precondition(lateLegacyError == "PROVIDER_RECOVERY_UNAVAILABLE", "A legacy provider request bypassed Clear")
    precondition(defaults.string(forKey: "keyboard_provider_result.provider-in-flight") == nil,
                 "A provider response after Clear must not enter legacy recovery")
    do {
      _ = try authority.completion(takeID: "provider-in-flight", ordinal: 0, transferID: "provider-in-flight-transfer")
      preconditionFailure("A provider response after Clear must not be readable")
    } catch {
      precondition(String(describing: error) == "blocked", "Unexpected provider authority error")
    }
    let sessionCountAfterProvider = RecoveryTestEnvironment.configurations.count

    let priorContainer = RecoveryTestEnvironment.container
    defer { try? FileManager.default.removeItem(at: priorContainer) }
    RecoveryTestEnvironment.container = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! FileManager.default.createDirectory(at: RecoveryTestEnvironment.container, withIntermediateDirectories: true)
    // Newer dictations and agent instructions must retain their existing safeguards.
    defaults.set("new-job", forKey: "keyboard_recording_job_id")
    defaults.set("recording", forKey: "keyboard_transcription_status")
    RecoveryTestEnvironment.deliver("{\"text\":\"Old result\",\"cleanupApplied\":true}", jobId: "old-job")
    precondition(defaults.string(forKey: "keyboard_transcription_status") == "recording")
    precondition(defaults.string(forKey: "keyboard_pending_transcript_job_id") == "old-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == nil)
    defaults.set("{\"jobId\":\"agent-job\"}", forKey: "keyboard_agent_job")
    RecoveryTestEnvironment.deliver("{\"text\":\"Send an email\"}", jobId: "agent-job")
    precondition(defaults.string(forKey: "keyboard_transcription_status") == "agent_error")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Old result", "An agent instruction must not be pasted as dictation")

    // An in-process upload must still resolve its JS promise, not become an orphan.
    var resolvedBody: String?
    let pending = PendingUpload(promise: Promise(resolve: { value in
      resolvedBody = (value as? [String: Any])?["body"] as? String
    }, reject: { _, _ in preconditionFailure("Successful upload rejected") }))
    let task = RecoveryTestEnvironment.session.dataTask(with: URL(string: "https://example.invalid/upload")!)
    UploadDelegate.shared.track(taskIdentifier: task.taskIdentifier, upload: pending)
    UploadDelegate.shared.urlSession(RecoveryTestEnvironment.session, dataTask: task, didReceive: Data("{\"text\":\"Live dictation\"}".utf8))
    UploadDelegate.shared.urlSession(RecoveryTestEnvironment.session, task: task, didCompleteWithError: nil)
    precondition(resolvedBody == "{\"text\":\"Live dictation\"}")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Old result")

    // A dictation the server already cleaned but that still has a translation to run stays in the
    // orphan slot, marked cleaned, for the app's recovery; a raw one clears that mark.
    precondition(defaults.string(forKey: "keyboard_orphaned_transcript_cleaned_job_id") == nil)
    defaults.set("es", forKey: "keyboard_recording_translation")
    defaults.set("translated-job", forKey: "keyboard_recording_translation_job_id")
    RecoveryTestEnvironment.deliver("{\"text\":\"Cleaned dictation\",\"cleanupApplied\":true}", jobId: "translated-job")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == "Cleaned dictation")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == "Cleaned dictation")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript_job_id") == "translated-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_transcript_cleaned_job_id") == "translated-job")
    RecoveryTestEnvironment.deliver("{\"text\":\"Raw dictation\"}", jobId: "raw-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript_job_id") == "raw-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_transcript_cleaned_job_id") == nil)
    // The snapshot belongs to another job: a cleaned result is not kept.
    RecoveryTestEnvironment.deliver("{\"text\":\"Other cleaned\",\"cleanupApplied\":true}", jobId: "other-job")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == nil)
    precondition(defaults.string(forKey: "keyboard_orphaned_transcript_cleaned_job_id") == nil)

    let legacyAuthority = TakeAuthority(journal: TakeJournal(directory: RecoveryTestEnvironment.container))
    var lateLegacy = ProviderRequest()
    lateLegacy.requestId = "legacy-provider-late"
    let legacyEndpoint = endpoint.replacingOccurrences(of: "/transcribe", with: "/provider-late")
    lateLegacy.url = legacyEndpoint
    lateLegacy.fileUri = audio.path
    let legacySnapshot: [String: Any] = ["version": 1, "jobId": "legacy-provider-late", "requestContext": "keyboard",
      "route": ["provider": "byok", "inferenceRoute": ["mode": "providers", "scope": "dictation", "providerId": "custom", "modelId": "speech-model", "endpoint": legacyEndpoint]]]
    lateLegacy.routeSnapshot = String(data: try! JSONSerialization.data(withJSONObject: legacySnapshot), encoding: .utf8)!
    var legacyCompletionError: String?
    module!.startProviderRequest(request: lateLegacy, promise: Promise(resolve: { _ in
      preconditionFailure("A legacy provider completion after Clear reached its caller")
    }, reject: { code, _ in DispatchQueue.main.async { legacyCompletionError = code } }))
    let legacyReadyDeadline = Date().addingTimeInterval(5)
    var legacyStarted = false
    while !legacyStarted && Date() < legacyReadyDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      legacyStarted = (try? String(contentsOf: readyURL, encoding: .utf8)) == "1"
    }
    precondition(legacyStarted, "The legacy provider request did not start before Clear")
    try! legacyAuthority.clear(verifiedActiveTakeID: nil)
    precondition((try? String(contentsOf: releaseURL, encoding: .utf8)) == "released")
    let legacyEndDeadline = Date().addingTimeInterval(5)
    while legacyCompletionError == nil && Date() < legacyEndDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    precondition(legacyCompletionError == "PROVIDER_RECOVERY_UNAVAILABLE", "A late legacy provider result bypassed Clear")
    precondition(defaults.string(forKey: "keyboard_provider_result.legacy-provider-late") == nil)
    defaults.removeObject(forKey: "keyboard_pending_transcript")
    defaults.removeObject(forKey: "keyboard_orphaned_raw_transcript")
    RecoveryTestEnvironment.deliver("{\"text\":\"Must stay cleared\"}", jobId: "legacy-late-job")
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == nil, "A late legacy completion bypassed Clear")
    precondition(defaults.string(forKey: "keyboard_orphaned_raw_transcript") == nil, "A late legacy completion restored an orphan")
    RecoveryTestEnvironment.deliver("{\"text\":\"Unidentified result\"}", jobId: nil)
    precondition(defaults.string(forKey: "keyboard_pending_transcript") == nil, "An unidentified completion bypassed Clear")

    subscriber.application?(
      UIApplication.shared, handleEventsForBackgroundURLSession: "com.openwhispr.background-uploader",
      completionHandler: { completions += 1 }
    )
    RecoveryTestEnvironment.finishEvents()
    precondition(completions == 2, "Later background wakeups must also complete")
    precondition(RecoveryTestEnvironment.configurations.count == sessionCountAfterProvider)
    print("PASS: \(CommandLine.arguments[1]) — recovery, session reuse, orphan safeguards, live promise and completion delivery")
  }
}
