import ExpoModulesCore
import AppGroupStorage
import Foundation
import UIKit

private struct UploadRequest: Record {
  @Field var url: String = ""
  @Field var fileUri: String = ""
  @Field var fileFieldName: String = "file"
  @Field var fileMimeType: String = "application/octet-stream"
  @Field var fileName: String?
  @Field var parameters: [String: String] = [:]
  @Field var headers: [String: String] = [:]
  @Field var timeoutSeconds: Double?
  @Field var guardedTakeId: String?
  @Field var guardedAttempt: Int?
  @Field var guardedTransferId: String?
  @Field var guardedUnit: String?
  @Field var guardedPurpose: String?
}

private struct ProviderRequest: Record {
  @Field var requestId: String = ""
  @Field var routeSnapshot: String?
  @Field var recoveryAudioUri: String?
  @Field var url: String = ""
  @Field var method: String = "POST"
  @Field var headers: [String: String] = [:]
  @Field var body: String?
  @Field var fileUri: String?
  @Field var fileFieldName: String = "file"
  @Field var fileMimeType: String = "application/octet-stream"
  @Field var fileName: String?
  @Field var parameters: [String: String] = [:]
  @Field var listParameters: [String: [String]] = [:]
  @Field var timeoutSeconds: Double = 60
  @Field var guardedTakeId: String?
  @Field var guardedAttempt: Int?
  @Field var guardedTransferId: String?
  @Field var guardedUnit: String?
}

private enum BackgroundUploaderConstants {
  static let sessionIdentifier = "com.openwhispr.background-uploader"
  static let pendingTranscriptKey = "keyboard_pending_transcript"
  static let pendingTranscriptJobIdKey = "keyboard_pending_transcript_job_id"
  static let orphanedRawTranscriptKey = "keyboard_orphaned_raw_transcript"
  static let orphanedRawTranscriptJobIdKey = "keyboard_orphaned_raw_transcript_job_id"
  static let orphanedTranscriptCleanedJobIdKey = "keyboard_orphaned_transcript_cleaned_job_id"
  static let recordingTranslationKey = "keyboard_recording_translation"
  static let recordingTranslationJobIdKey = "keyboard_recording_translation_job_id"
  static let recordingJobIdKey = "keyboard_recording_job_id"
  static let transcriptionStatusKey = "keyboard_transcription_status"
  static let transcriptionErrorKey = "keyboard_transcription_error"
  static let transcriptionStatusUpdatedAtMsKey = "keyboard_transcription_status_updated_at_ms"
  static let agentJobKey = "keyboard_agent_job"
  static var darwinStatusNotificationName: String {
    "\(bundleId).keyboardStatusChanged"
  }
  static var darwinTranscriptReadyNotificationName: String {
    "\(bundleId).transcriptReady"
  }

  // Derived from the host app's bundle id so the same module works for any
  // signing identity (the convention is `group.<bundle-id>`).
  static var bundleId: String {
    Bundle.main.bundleIdentifier ?? "com.gizmolabs.openwhispr"
  }

  static var appGroupId: String {
    return "group.\(bundleId)"
  }

  static func postDarwinNotification(_ name: String) {
    let center = CFNotificationCenterGetDarwinNotifyCenter()
    CFNotificationCenterPostNotification(
      center,
      CFNotificationName(name as CFString),
      nil,
      nil,
      true
    )
  }
}

private struct GuardedUploadIdentity: Codable {
  static let prefix = "openwhispr-guarded-v1:"
  let takeID: String
  let ordinal: Int
  let transferID: String

  var description: String? {
    guard let data = try? JSONEncoder().encode(self), let json = String(data: data, encoding: .utf8) else { return nil }
    return Self.prefix + json
  }

  static func decode(_ description: String?) -> GuardedUploadIdentity? {
    guard let description, description.hasPrefix(prefix),
          let data = String(description.dropFirst(prefix.count)).data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
}

private struct GuardedUploadCompletion: Codable {
  let status: Int
  let body: Data
  let errorDomain: String?
  let errorCode: Int?
}

private final class PendingUpload {
  let promise: Promise
  var responseData = Data()
  var bodyFileUrl: URL?
  let startedAtMs = Int(Date().timeIntervalSince1970 * 1000)
  var bodyBuildMs: Int = 0
  init(promise: Promise) { self.promise = promise }
}

private final class UploadDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
  static let shared = UploadDelegate()
  // Background relaunches can precede React Native. Both entry points must
  // retain the same session so pending transfers keep their delegate.
  static let session: URLSession = {
    let config = URLSessionConfiguration.background(
      withIdentifier: BackgroundUploaderConstants.sessionIdentifier
    )
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false
    config.waitsForConnectivity = true
    config.allowsCellularAccess = true
    config.timeoutIntervalForRequest = 45
    config.timeoutIntervalForResource = 60
    return URLSession(configuration: config, delegate: shared, delegateQueue: nil)
  }()
  private let lock = NSLock()
  private var pending: [Int: PendingUpload] = [:]
  // Buffers response bytes for tasks not tracked by an in-process promise
  // (i.e. completions arriving after a previous app process was killed).
  private var orphanedBuffers: [Int: Data] = [:]

  func track(taskIdentifier: Int, upload: PendingUpload) {
    lock.lock(); defer { lock.unlock() }
    pending[taskIdentifier] = upload
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    if pending[dataTask.taskIdentifier] != nil {
      pending[dataTask.taskIdentifier]?.responseData.append(data)
    } else {
      orphanedBuffers[dataTask.taskIdentifier, default: Data()].append(data)
    }
    lock.unlock()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let upload = pending.removeValue(forKey: task.taskIdentifier)
    let orphanData = orphanedBuffers.removeValue(forKey: task.taskIdentifier) ?? Data()
    lock.unlock()

    if task.taskDescription?.hasPrefix(GuardedUploadIdentity.prefix) == true {
      guard let identity = GuardedUploadIdentity.decode(task.taskDescription),
            let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId) else {
        upload?.promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload result could not be safely retained.")
        return
      }
      let errorInfo = error as NSError?
      let completion = GuardedUploadCompletion(status: (task.response as? HTTPURLResponse)?.statusCode ?? 0,
        body: upload?.responseData ?? orphanData, errorDomain: errorInfo?.domain, errorCode: errorInfo?.code)
      do {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try TakeAuthority(journal: TakeJournal(directory: container)).retainCompletion(
          takeID: identity.takeID, ordinal: identity.ordinal, transferID: identity.transferID,
          completion: encoder.encode(completion))
      } catch {
        upload?.promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload result could not be safely retained.")
        return
      }
      if let upload { handleAlive(upload: upload, task: task, error: error) }
      return
    }
    if let upload {
      handleAlive(upload: upload, task: task, error: error)
    } else if error == nil {
      handleOrphaned(responseData: orphanData, jobId: task.taskDescription)
    }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    DispatchQueue.main.async {
      BackgroundUploadRecovery.invokeCompletionHandler()
    }
  }

  private func handleAlive(upload: PendingUpload, task: URLSessionTask, error: Error?) {
    if let bodyFileUrl = upload.bodyFileUrl {
      try? FileManager.default.removeItem(at: bodyFileUrl)
    }
    if let error {
      // The same code the provider transport uses, so Automatic can tell "no network" from a failed upload.
      let nsError = error as NSError
      let undelivered = TakeAuthority.isUndeliveredTransportError(domain: nsError.domain, code: nsError.code)
      upload.promise.reject(undelivered ? "PROVIDER_UNDELIVERED" : "BG_UPLOAD_ERROR", error.localizedDescription)
      return
    }
    let httpResponse = task.response as? HTTPURLResponse
    let body = String(data: upload.responseData, encoding: .utf8) ?? ""
    let uploadMs = Int(Date().timeIntervalSince1970 * 1000) - upload.startedAtMs
    upload.promise.resolve([
      "status": httpResponse?.statusCode ?? 0,
      "body": body,
      "uploadMs": uploadMs,
      "bodyBuildMs": upload.bodyBuildMs
    ])
  }

  private func handleOrphaned(responseData: Data, jobId: String?) {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId) else { return }
    let authority = TakeAuthority(journal: TakeJournal(directory: container))
    do {
      try authority.writeLegacyRecovery(takeID: jobId) {
        self.publishLegacyOrphan(responseData: responseData, jobId: jobId)
      }
    } catch {
      return
    }
  }

  private func publishLegacyOrphan(responseData: Data, jobId: String?) {
    guard let json = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
          let defaults = UserDefaults(suiteName: BackgroundUploaderConstants.appGroupId)
    else {
      #if DEBUG
      NSLog("[BackgroundUploader] orphaned completion discarded (no parseable text)")
      #endif
      return
    }

    let textCandidates = [
      json["text"],
      json["cleanedText"],
      json["cleaned_text"],
      json["transcript"]
    ]
    guard let text = textCandidates.compactMap({ ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) })
      .first(where: { !$0.isEmpty }) else {
      #if DEBUG
      NSLog("[BackgroundUploader] orphaned completion discarded (empty text)")
      #endif
      return
    }

    let cleanupApplied =
      (json["cleanupApplied"] as? Bool)
      ?? (json["cleanup_applied"] as? Bool)
      ?? false

    func writeJobId(_ jobId: String?, forKey key: String) {
      if let jobId, !jobId.isEmpty {
        defaults.set(jobId, forKey: key)
      } else {
        defaults.removeObject(forKey: key)
      }
    }

    // A newer recording is already in flight when the active recording jobId
    // differs from this (now stale) completion. In that case the transcript
    // must not commandeer the shared handoff status, or recording #2's UI
    // would briefly flip to "ready"/"Inserting".
    let activeJobId = defaults.string(forKey: BackgroundUploaderConstants.recordingJobIdKey)
    let supersededByNewerRecording: Bool = {
      guard let jobId, !jobId.isEmpty, let activeJobId, !activeJobId.isEmpty else { return false }
      return jobId != activeJobId
    }()

    // Guard: if this orphaned job was an agent job, do NOT paste the raw
    // instruction (e.g. "write a follow-up email") into the keyboard's pending
    // transcript slot — that would insert the prompt verbatim. Instead, signal
    // agent_error so the keyboard can show an appropriate recovery UI.
    if let agentJobJson = defaults.string(forKey: BackgroundUploaderConstants.agentJobKey),
       let agentJobData = agentJobJson.data(using: .utf8),
       let agentJob = try? JSONSerialization.jsonObject(with: agentJobData) as? [String: Any],
       let agentJobId = agentJob["jobId"] as? String,
       let orphanJobId = jobId,
       !agentJobId.isEmpty,
       agentJobId == orphanJobId {
      defaults.set("agent_error", forKey: BackgroundUploaderConstants.transcriptionStatusKey)
      defaults.set(
        String(Int(Date().timeIntervalSince1970 * 1000)),
        forKey: BackgroundUploaderConstants.transcriptionStatusUpdatedAtMsKey
      )
      defaults.set("orphaned_agent_job", forKey: BackgroundUploaderConstants.transcriptionErrorKey)
      defaults.synchronize()
      BackgroundUploaderConstants.postDarwinNotification(BackgroundUploaderConstants.darwinStatusNotificationName)
      #if DEBUG
      NSLog(
        "[BackgroundUploader] orphaned agent job %@ — set agent_error, skipped pending transcript",
        agentJobId
      )
      #endif
      return
    }

    // Always deliver the transcript to the keyboard's pending slot so it is
    // never lost — even if the app is never relaunched to run JS-side cleanup.
    // The keyboard rejects it on consume when its jobId is stale.
    defaults.set(text, forKey: BackgroundUploaderConstants.pendingTranscriptKey)
    writeJobId(jobId, forKey: BackgroundUploaderConstants.pendingTranscriptJobIdKey)

    // A language picked for this dictation still has to be applied, and only the app's orphan
    // recovery translates, so text the server already cleaned is kept for it too.
    let translationPending: Bool = {
      guard let jobId, !jobId.isEmpty,
            defaults.string(forKey: BackgroundUploaderConstants.recordingTranslationJobIdKey) == jobId,
            let target = defaults.string(forKey: BackgroundUploaderConstants.recordingTranslationKey)
      else { return false }
      return !target.isEmpty
    }()

    if cleanupApplied && !translationPending {
      defaults.removeObject(forKey: BackgroundUploaderConstants.orphanedRawTranscriptKey)
      defaults.removeObject(forKey: BackgroundUploaderConstants.orphanedRawTranscriptJobIdKey)
      defaults.removeObject(forKey: BackgroundUploaderConstants.orphanedTranscriptCleanedJobIdKey)
    } else {
      // Preserve the text so the app, on next launch, can clean it (unless the server already
      // did) and translate it, persist it to history, and upgrade the pending slot if it hasn't
      // been consumed.
      defaults.set(text, forKey: BackgroundUploaderConstants.orphanedRawTranscriptKey)
      writeJobId(jobId, forKey: BackgroundUploaderConstants.orphanedRawTranscriptJobIdKey)
      if cleanupApplied {
        writeJobId(jobId, forKey: BackgroundUploaderConstants.orphanedTranscriptCleanedJobIdKey)
      } else {
        defaults.removeObject(forKey: BackgroundUploaderConstants.orphanedTranscriptCleanedJobIdKey)
      }
    }

    if !supersededByNewerRecording {
      defaults.set("ready", forKey: BackgroundUploaderConstants.transcriptionStatusKey)
      defaults.set(
        String(Int(Date().timeIntervalSince1970 * 1000)),
        forKey: BackgroundUploaderConstants.transcriptionStatusUpdatedAtMsKey
      )
    }
    defaults.synchronize()
    if !supersededByNewerRecording {
      BackgroundUploaderConstants.postDarwinNotification(BackgroundUploaderConstants.darwinStatusNotificationName)
    }
    BackgroundUploaderConstants.postDarwinNotification(
      BackgroundUploaderConstants.darwinTranscriptReadyNotificationName
    )
    #if DEBUG
    NSLog(
      "[BackgroundUploader] orphaned completion delivered cleanupApplied=%d stale=%d chars=%ld",
      cleanupApplied ? 1 : 0,
      supersededByNewerRecording ? 1 : 0,
      text.count
    )
    #endif
  }
}

public enum BackgroundUploadRecovery {
  private static let lock = NSLock()
  private static var pendingCompletionHandler: (() -> Void)?

  public static func handleEvents(
    for identifier: String,
    completionHandler: @escaping () -> Void
  ) -> Bool {
    guard identifier == BackgroundUploaderConstants.sessionIdentifier else {
      return false
    }
    Self.lock.lock()
    Self.pendingCompletionHandler = completionHandler
    Self.lock.unlock()
    // UIKit may relaunch us without connecting a scene or initializing Expo modules.
    _ = UploadDelegate.session
    return true
  }

  static func invokeCompletionHandler() {
    lock.lock()
    let handler = pendingCompletionHandler
    pendingCompletionHandler = nil
    lock.unlock()
    handler?()
  }
}

public class BackgroundUploaderModule: Module {
  private let session = UploadDelegate.session
  private let providerTransport = ProviderRequestTransport()

  public func definition() -> ModuleDefinition {
    Name("BackgroundUploader")

    Function("supportsGuardedTake") { true }
    Function("supportsGuardedProvider") { true }

    AsyncFunction("upload") { (request: UploadRequest, promise: Promise) in
      self.startUpload(request: request, promise: promise)
    }

    AsyncFunction("requestProvider") { (request: ProviderRequest, promise: Promise) in
      self.startProviderRequest(request: request, promise: promise)
    }

    Function("listProviderRecoveryJobIds") { () throws -> [String] in
      try ProviderRecoveryStore.listPendingJobIds()
    }

    Function("clearProviderRecovery") { (jobId: String) throws in
      try ProviderRecoveryStore.clear(jobId: jobId)
    }

    Function("cancelProviderRequest") { (requestId: String) in
      self.providerTransport.cancel(requestId: requestId)
    }
  }

  fileprivate func startProviderRequest(request: ProviderRequest, promise: Promise) {
    guard let url = URL(string: request.url), ProviderRequestTransport.isAllowedURL(url) else {
      promise.reject(ProviderTransportError.invalidURL.code, ProviderTransportError.invalidURL.message)
      return
    }
    let snapshotJSON = request.routeSnapshot
    let metadata = ProviderJobMetadata.decode(snapshotJSON)
    let audioUri = request.recoveryAudioUri ?? request.fileUri ?? ""
    let guardFieldsPresent = request.guardedTakeId != nil || request.guardedAttempt != nil ||
      request.guardedTransferId != nil || request.guardedUnit != nil
    let guarded: GuardedProviderRequest?
    if guardFieldsPresent {
      guard let takeID = request.guardedTakeId, let ordinal = request.guardedAttempt,
            let transferID = request.guardedTransferId, let unit = request.guardedUnit,
            let snapshotJSON, metadata?.jobId == takeID,
            let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId) else {
        promise.reject("PROVIDER_ADMISSION_DENIED", "Unable to verify this provider request.")
        return
      }
      guarded = GuardedProviderRequest(authority: TakeAuthority(journal: TakeJournal(directory: container)),
                                       takeID: takeID, ordinal: ordinal, transferID: transferID, unit: unit) {
        try ProviderRecoveryStore.savePending(snapshotJSON: snapshotJSON, audioUri: audioUri)
      }
    } else {
      guarded = nil
    }
    let legacyAuthority: TakeAuthority?
    if guarded == nil && snapshotJSON != nil {
      guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId), metadata != nil else {
        promise.reject("PROVIDER_ADMISSION_DENIED", "Unable to verify this provider request.")
        return
      }
      legacyAuthority = TakeAuthority(journal: TakeJournal(directory: container))
    } else {
      legacyAuthority = nil
    }
    if let snapshotJSON {
      if let error = ProviderRequestTransport.recoveryError(snapshotJSON: snapshotJSON, destination: url, audioUri: audioUri) {
        promise.reject(error.code, error.message)
        return
      }
      if let legacyAuthority {
        do {
          try legacyAuthority.writeLegacyRecovery(takeID: metadata?.jobId) {
            try ProviderRecoveryStore.savePending(snapshotJSON: snapshotJSON, audioUri: audioUri)
          }
        } catch {
          promise.reject("PROVIDER_RECOVERY_UNAVAILABLE", "Unable to preserve the original recording for recovery.")
          return
        }
      }
    }
    var headers = request.headers
    var bodyFileURL: URL?
    if let fileUri = request.fileUri {
      guard request.body == nil, let fileURL = ProviderRequestTransport.fileURL(from: fileUri) else {
        promise.reject(ProviderTransportError.audioUnavailable.code, ProviderTransportError.audioUnavailable.message)
        return
      }
      if let error = ProviderRequestTransport.audioFileError(fileURL) {
        promise.reject(error.code, error.message)
        return
      }
      let fileName = request.fileName ?? fileURL.lastPathComponent
      let headerValues = [request.fileFieldName, request.fileMimeType, fileName] + Array(request.parameters.keys) + Array(request.listParameters.keys)
      guard headerValues.allSatisfy({ !$0.contains("\r") && !$0.contains("\n") && !$0.contains("\"") && !$0.contains("\\") }) else {
        promise.reject(ProviderTransportError.invalidRequest.code, ProviderTransportError.invalidRequest.message)
        return
      }
      let boundary = "----OpenWhisprProviderBoundary\(UUID().uuidString)"
      do {
        bodyFileURL = try ProviderRequestTransport.multipartBodyFile(boundary: boundary, parameters: request.parameters, listParameters: request.listParameters, fileFieldName: request.fileFieldName, fileName: fileName, fileMimeType: request.fileMimeType, fileUrl: fileURL)
      } catch {
        promise.reject("PROVIDER_AUDIO_UNAVAILABLE", "Unable to prepare the recorded audio for upload.")
        return
      }
      headers = headers.filter { $0.key.lowercased() != "content-type" }
      headers["Content-Type"] = "multipart/form-data; boundary=\(boundary)"
    }
    DispatchQueue.main.async {
      var backgroundTask: UIBackgroundTaskIdentifier = .invalid
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Provider request") {
        // iOS terminates the app unless the task ends inside this handler.
        self.providerTransport.expire(requestId: request.requestId)
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
      }
      let admit: (() -> Void) throws -> Void = { resume in
        if let guarded { try guarded.admit(resume) }
        else if let legacyAuthority { try legacyAuthority.writeLegacyRecovery(takeID: metadata?.jobId, write: resume) }
        else { resume() }
      }
      self.providerTransport.request(requestId: request.requestId, url: url, method: request.method, headers: headers, body: request.body.map { Data($0.utf8) }, bodyFileURL: bodyFileURL, timeout: request.timeoutSeconds, admit: admit) { result in
        DispatchQueue.main.async {
          if backgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTask)
            backgroundTask = .invalid
          }
        }
        if let guarded {
          if case .failure(.admissionDenied) = result {
            promise.reject(ProviderTransportError.admissionDenied.code, ProviderTransportError.admissionDenied.message)
            return
          }
          do { try guarded.retain(result) }
          catch {
            promise.reject("PROVIDER_ADMISSION_DENIED", "Unable to retain this provider result.")
            return
          }
        }
        switch result {
        case .success(let response):
          if let legacyAuthority, (200..<300).contains(response.status), let snapshotJSON, let metadata, let text = metadata.transcript(from: response.body) {
            do {
              try legacyAuthority.writeLegacyRecovery(takeID: metadata.jobId) {
                try ProviderRecoveryStore.saveResult(snapshotJSON: snapshotJSON, text: text)
              }
            } catch {
              promise.reject("PROVIDER_RECOVERY_UNAVAILABLE", "The transcript could not be saved for recovery. The original audio is retained.")
              return
            }
          }
          promise.resolve([
            "status": response.status,
            "body": response.body,
            "url": response.url,
            "headers": response.headers,
            "promptUnsupported": response.promptUnsupported,
          ])
        case .failure(let error):
          promise.reject(error.code, error.message)
        }
      }
    }
  }

  fileprivate func startUpload(request: UploadRequest, promise: Promise) {
    guard let url = URL(string: request.url) else {
      promise.reject("BG_UPLOAD_BAD_URL", "Invalid URL: \(request.url)")
      return
    }

    let fileUrl: URL
    if request.fileUri.hasPrefix("file://") {
      guard let parsed = URL(string: request.fileUri) else {
        promise.reject("BG_UPLOAD_BAD_FILE", "Invalid fileUri: \(request.fileUri)")
        return
      }
      fileUrl = parsed
    } else {
      fileUrl = URL(fileURLWithPath: request.fileUri)
    }

    guard FileManager.default.fileExists(atPath: fileUrl.path) else {
      promise.reject("BG_UPLOAD_MISSING_FILE", "File does not exist: \(fileUrl.path)")
      return
    }

    let resolvedFileName = request.fileName ?? fileUrl.lastPathComponent
    let boundary = "----OpenWhisprBoundary\(UUID().uuidString)"

    let bodyFileUrl: URL
    let bodyBuildStartedAt = Int(Date().timeIntervalSince1970 * 1000)
    do {
      bodyFileUrl = try ProviderRequestTransport.multipartBodyFile(
        boundary: boundary,
        parameters: request.parameters,
        fileFieldName: request.fileFieldName,
        fileName: resolvedFileName,
        fileMimeType: request.fileMimeType,
        fileUrl: fileUrl
      )
    } catch {
      promise.reject("BG_UPLOAD_BODY_ERROR", "Failed to build multipart body: \(error.localizedDescription)")
      return
    }
    let bodyBuildMs = Int(Date().timeIntervalSince1970 * 1000) - bodyBuildStartedAt

    var urlRequest = URLRequest(url: url)
    urlRequest.httpMethod = "POST"
    urlRequest.timeoutInterval = request.timeoutSeconds ?? 45
    urlRequest.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    for (key, value) in request.headers {
      urlRequest.setValue(value, forHTTPHeaderField: key)
    }

    let task = session.uploadTask(with: urlRequest, fromFile: bodyFileUrl)
    task.taskDescription = request.parameters["jobId"]
    let pending = PendingUpload(promise: promise)
    pending.bodyFileUrl = bodyFileUrl
    pending.bodyBuildMs = bodyBuildMs
    let guardFieldsPresent = request.guardedTakeId != nil || request.guardedAttempt != nil ||
      request.guardedTransferId != nil || request.guardedUnit != nil || request.guardedPurpose != nil
    if guardFieldsPresent {
      guard let takeID = request.guardedTakeId, let ordinal = request.guardedAttempt,
            let transferID = request.guardedTransferId, let unit = request.guardedUnit,
            let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId) else {
        task.cancel()
        try? FileManager.default.removeItem(at: bodyFileUrl)
        promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload could not be safely admitted.")
        return
      }
      guard let description = GuardedUploadIdentity(takeID: takeID, ordinal: ordinal, transferID: transferID).description else {
        task.cancel()
        try? FileManager.default.removeItem(at: bodyFileUrl)
        promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload could not be safely admitted.")
        return
      }
      task.taskDescription = description
      do {
        let purpose: TakeAuthority.TransferPurpose?
        if let rawPurpose = request.guardedPurpose {
          guard let value = TakeAuthority.TransferPurpose(rawValue: rawPurpose),
                value == .cloudTranscribe || value == .cloudFused else {
            throw NSError(domain: "BackgroundUploader", code: 1)
          }
          purpose = value
        } else {
          purpose = nil
        }
        try TakeAuthority(journal: TakeJournal(directory: container)).admit(
          takeID: takeID, ordinal: ordinal, transferID: transferID, unit: unit, purpose: purpose
        ) {
          UploadDelegate.shared.track(taskIdentifier: task.taskIdentifier, upload: pending)
          task.resume()
        }
      } catch {
        task.cancel()
        try? FileManager.default.removeItem(at: bodyFileUrl)
        promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload could not be safely admitted.")
      }
      return
    }
    if let jobID = request.parameters["jobId"], !jobID.isEmpty {
      do {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BackgroundUploaderConstants.appGroupId) else {
          throw NSError(domain: "BackgroundUploader", code: 2)
        }
        try TakeAuthority(journal: TakeJournal(directory: container)).admitLegacyUpload(takeID: jobID) {
          UploadDelegate.shared.track(taskIdentifier: task.taskIdentifier, upload: pending)
          task.resume()
        }
      } catch {
        task.cancel()
        try? FileManager.default.removeItem(at: bodyFileUrl)
        promise.reject("BG_UPLOAD_GUARD_UNAVAILABLE", "The upload could not be safely admitted.")
      }
      return
    }
    UploadDelegate.shared.track(taskIdentifier: task.taskIdentifier, upload: pending)
    #if DEBUG
    NSLog(
      "[BackgroundUploader] upload task=%ld file=%@ bodyBuildMs=%d",
      task.taskIdentifier,
      resolvedFileName,
      bodyBuildMs
    )
    #endif
    task.resume()
  }
}
