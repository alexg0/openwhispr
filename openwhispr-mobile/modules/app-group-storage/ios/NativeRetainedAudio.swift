import Foundation
import Darwin

final class NativeRetainedAudio {
  enum AudioError: Error { case invalidPath, conflictingAudio }
  private let authority: TakeAuthority
  private let root: URL
  private let pickerRoot: URL
  private let temporaryDirectory: URL
  private let directDirectory: URL?
  private let files: FileManager
  private let remove: (URL) throws -> Void

  init(authority: TakeAuthority, cacheDirectory: URL, files: FileManager = .default,
       temporaryDirectory: URL? = nil, directDirectory: URL? = nil, remove: ((URL) throws -> Void)? = nil) {
    self.authority = authority
    self.root = cacheDirectory.appendingPathComponent("transcript-audio", isDirectory: true)
    self.pickerRoot = cacheDirectory.appendingPathComponent("DocumentPicker", isDirectory: true)
    self.temporaryDirectory = temporaryDirectory ?? files.temporaryDirectory
    self.directDirectory = directDirectory?.standardizedFileURL
    self.files = files
    self.remove = remove ?? { try files.removeItem(at: $0) }
  }

  func retain(takeID: String, source: URL, extension ext: String, preserveSource: Bool = false) throws -> String {
    let allowedID = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    let allowedExtension = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789")
    guard !takeID.isEmpty, takeID.utf8.count <= 80, takeID.unicodeScalars.allSatisfy({ allowedID.contains($0) }),
          !ext.isEmpty, ext.utf8.count <= 8, ext.unicodeScalars.allSatisfy({ allowedExtension.contains($0) }),
          source.isFileURL else { throw AudioError.invalidPath }
    let destination = root.appendingPathComponent("\(takeID).\(ext)")
    let temporary = root.appendingPathComponent("\(takeID).\(ext).pending")
    let sourceDirectory = source.deletingLastPathComponent().standardizedFileURL
    let ownedRecording = !preserveSource && sourceDirectory == temporaryDirectory.standardizedFileURL &&
      source.lastPathComponent.hasPrefix("openwhispr_recording_")
    let ownedPickerCopy = preserveSource && sourceDirectory == pickerRoot.standardizedFileURL
    let ownedSource = ownedRecording || ownedPickerCopy ? source.absoluteString : nil
    try authority.retainAudio(takeID: takeID, uri: destination.absoluteString, sourceURI: ownedSource) {
      try files.createDirectory(at: root, withIntermediateDirectories: true)
      if files.fileExists(atPath: destination.path) {
        guard files.contentsEqual(atPath: source.path, andPath: destination.path) else { throw AudioError.conflictingAudio }
        return
      }
      try? files.removeItem(at: temporary)
      do {
        try files.copyItem(at: source, to: temporary)
        try files.moveItem(at: temporary, to: destination)
      } catch {
        try? files.removeItem(at: temporary)
        throw error
      }
    }
    return destination.absoluteString
  }

  func release(takeID: String, version: String) throws -> Bool {
    var removed = false
    try authority.releaseAcknowledgedAudio(takeID: takeID, version: version) { uri, source in
      removed = try self.removeAudio(uri: uri, source: source)
    }
    return removed
  }

  func erase(takeID: String) throws -> Bool {
    let uri = try authority.erasureAudio(takeID: takeID)
    let source = try authority.erasureSourceAudio(takeID: takeID)
    return try removeAudio(uri: uri, source: source)
  }

  func erasePending() throws -> [String] {
    var refused: [String] = []
    for id in try authority.pendingErasures() {
      do {
        if try !erase(takeID: id) { refused.append(id) }
      } catch {
        refused.append(id)
      }
    }
    return refused
  }

  func removeAudio(uri: String?, source: String?) throws -> Bool {
    guard let paths = try audioPaths(uri: uri, source: source) else { return false }
    for url in paths where try exists(url) {
      do { try remove(url) } catch { return false }
    }
    for url in paths where try exists(url) { return false }
    return true
  }

  func audioAbsent(uri: String?, source: String?) throws -> Bool {
    guard let paths = try audioPaths(uri: uri, source: source) else { return false }
    for url in paths where try exists(url) { return false }
    return true
  }

  private func audioPaths(uri: String?, source: String?) throws -> [URL]? {
    guard let uri else { return try sourcePath(source).map { [$0] } ?? [] }
    guard let destination = URL(string: uri), destination.isFileURL else { throw AudioError.invalidPath }
    let directory = destination.deletingLastPathComponent().standardizedFileURL
    let isDirect = directDirectory != nil && directory == directDirectory && destination.pathExtension == "m4a"
    guard directory == root.standardizedFileURL || isDirect else { throw AudioError.invalidPath }
    let temporary = URL(fileURLWithPath: destination.path + ".pending")
    var paths = [destination, temporary]
    if isDirect {
      let id = destination.deletingPathExtension().lastPathComponent
      let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
      guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
        throw AudioError.invalidPath
      }
      paths += ["pcm", "wav", "body", "json", "partial.m4a"].map { directory.appendingPathComponent("\(id).\($0)") }
    }
    if let sourceURL = try sourcePath(source) { paths.append(sourceURL) }
    return paths
  }

  private func sourcePath(_ source: String?) throws -> URL? {
    guard let source else { return nil }
    guard let sourceURL = URL(string: source), sourceURL.isFileURL else { throw AudioError.invalidPath }
    let directory = sourceURL.deletingLastPathComponent().standardizedFileURL
    guard (directory == temporaryDirectory.standardizedFileURL && sourceURL.lastPathComponent.hasPrefix("openwhispr_recording_")) ||
          directory == pickerRoot.standardizedFileURL else { throw AudioError.invalidPath }
    return sourceURL
  }

  private func exists(_ url: URL) throws -> Bool {
    var metadata = stat()
    if lstat(url.path, &metadata) == 0 { return true }
    guard errno == ENOENT else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    return false
  }
}
