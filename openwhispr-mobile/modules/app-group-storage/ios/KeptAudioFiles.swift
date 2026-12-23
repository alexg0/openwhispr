import Foundation

/// Seven-day dictation copies live in Application Support, which iOS never purges under storage
/// pressure, in a folder excluded from backup. A copy is addressed by its take id alone, so an
/// erasure still finds a file whose index entry was lost to a crash.
final class KeptAudioFiles {
  enum KeptAudioError: Error { case invalidPath }
  private let root: URL
  private let files: FileManager

  init(applicationSupport: URL, files: FileManager = .default) {
    self.root = applicationSupport.appendingPathComponent("KeptTakeAudio", isDirectory: true)
    self.files = files
  }

  func keep(id: String, source: URL, extension ext: String) throws -> URL {
    let allowedID = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    let allowedExtension = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789")
    guard !id.isEmpty, id.utf8.count <= 80, id.unicodeScalars.allSatisfy({ allowedID.contains($0) }),
          !ext.isEmpty, ext.utf8.count <= 8, ext.unicodeScalars.allSatisfy({ allowedExtension.contains($0) }),
          source.isFileURL else { throw KeptAudioError.invalidPath }
    try files.createDirectory(at: root, withIntermediateDirectories: true)
    var folder = root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    let destination = root.appendingPathComponent("\(id).\(ext)")
    let temporary = root.appendingPathComponent("\(id).\(ext).pending")
    try? files.removeItem(at: temporary)
    try? files.removeItem(at: destination)
    do {
      try files.copyItem(at: source, to: temporary)
      try files.moveItem(at: temporary, to: destination)
    } catch {
      try? files.removeItem(at: temporary)
      throw error
    }
    return destination
  }

  /// Removes every file kept for the id, finished or half-written; true once none is left.
  func erase(id: String) throws -> Bool {
    guard !id.isEmpty, !id.contains("/"), !id.contains("..") else { throw KeptAudioError.invalidPath }
    guard files.fileExists(atPath: root.path) else { return true }
    for name in try files.contentsOfDirectory(atPath: root.path) where name.hasPrefix("\(id).") {
      try files.removeItem(at: root.appendingPathComponent(name))
    }
    let left = try files.contentsOfDirectory(atPath: root.path).contains { $0.hasPrefix("\(id).") }
    return !left
  }
}
