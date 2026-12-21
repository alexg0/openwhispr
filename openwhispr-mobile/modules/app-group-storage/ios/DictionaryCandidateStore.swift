import Foundation

/// A word the keyboard thinks the dictionary should hold, after the user fixed it in a take.
/// Only the word and why it came are kept; the text the user typed never leaves the keyboard.
struct DictionaryCandidate: Codable, Equatable {
  /// `speech`: the dictation misheard it. `cleanup`: speech heard it and the cleanup changed it.
  var word: String
  var reason: String
  var language: String
  /// Milliseconds since 1970.
  var at: Int64
  /// The signed-in account the keyboard last knew, so another account never takes the word.
  var account: String?
}

/// `dictionary-candidates.json` in the App Group: the keyboard appends, the app drains. The
/// sibling `.lock` file serializes both, as `LearnedWordStore` does, and a busy lock is never
/// waited on, since the keyboard writes from its main thread.
enum DictionaryCandidateStore {
  static let fileName = "dictionary-candidates.json"
  static let limit = 200

  static func url(in container: URL) -> URL {
    container.appendingPathComponent(fileName)
  }

  @discardableResult
  static func append(_ items: [DictionaryCandidate], to url: URL) -> Bool {
    guard !items.isEmpty else { return true }
    return locked(url) { existing in
      var merged = existing
      for item in items where !merged.contains(where: { $0.word.lowercased() == item.word.lowercased() }) {
        merged.append(item)
      }
      return Array(merged.suffix(limit))
    } != nil
  }

  /// Everything waiting, left in place.
  static func pending(at url: URL) -> [DictionaryCandidate] {
    read(url)
  }

  /// Takes everything waiting and empties the file. nil when the file was busy or unwritable,
  /// in which case nothing was taken.
  static func drain(at url: URL) -> [DictionaryCandidate]? {
    var taken: [DictionaryCandidate] = []
    let done = locked(url) { existing in
      taken = existing
      return []
    }
    return done == nil ? nil : taken
  }

  private static func read(_ url: URL) -> [DictionaryCandidate] {
    guard let data = try? Data(contentsOf: url) else { return [] }
    return (try? JSONDecoder().decode([DictionaryCandidate].self, from: data)) ?? []
  }

  private static func locked(_ url: URL, _ change: ([DictionaryCandidate]) -> [DictionaryCandidate]) -> Bool? {
    let descriptor = open(url.appendingPathExtension("lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else { return nil }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { return nil }
    let existing = read(url)
    let updated = change(existing)
    guard updated != existing else { return true }
    do {
      try JSONEncoder().encode(updated).write(to: url, options: .atomic)
      return true
    } catch {
      return nil
    }
  }
}
