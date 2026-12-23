import Foundation

@main
struct KeptAudioFilesTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let kept = KeptAudioFiles(applicationSupport: root)
    let source = URL(fileURLWithPath: #filePath)

    let copy = try kept.keep(id: "take-42", source: source, extension: "m4a")
    precondition(FileManager.default.contentsEqual(atPath: source.path, andPath: copy.path), "The copy differs from the recording")
    precondition(FileManager.default.fileExists(atPath: source.path), "Keeping a copy consumed the recording")
    let excluded = try copy.deletingLastPathComponent().resourceValues(forKeys: [.isExcludedFromBackupKey])
    precondition(excluded.isExcludedFromBackup == true, "The kept folder is not excluded from backup")

    // A copy interrupted by a crash leaves a pending file; erasing by id removes it with the finished one.
    let pending = copy.deletingLastPathComponent().appendingPathComponent("take-42.wav.pending")
    try Data("partial".utf8).write(to: pending)
    let other = try kept.keep(id: "take-43", source: source, extension: "m4a")
    let finished = try kept.erase(id: "take-42")
    precondition(finished, "Erasure did not finish")
    precondition(!FileManager.default.fileExists(atPath: copy.path) && !FileManager.default.fileExists(atPath: pending.path), "A copy survived its erasure")
    precondition(FileManager.default.fileExists(atPath: other.path), "Erasing one take removed another's copy")
    let again = try kept.erase(id: "take-42")
    precondition(again, "Erasing twice failed")

    for bad in ["../escape", "a/b", ""] {
      do { _ = try kept.keep(id: bad, source: source, extension: "m4a"); preconditionFailure("An id escaped the folder") }
      catch KeptAudioFiles.KeptAudioError.invalidPath {}
    }
    print("KeptAudioFilesTests passed")
  }
}
