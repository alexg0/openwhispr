import Foundation

/// Decides which words the user fixed in a dictated take belong in the dictionary. It sees
/// three texts: the raw transcript, the cleaned text that was typed, and the text as the user
/// left it. Cleaned against edited finds the fix; raw tells a speech mishearing from a change
/// the cleanup made. Everything stays in memory and only the chosen words come out.
struct TakeFixJudge {
  struct Fix: Equatable {
    var word: String
    var reason: String
  }

  /// Whether a word is an ordinary word of the keyboard's language, which is never a name.
  var isCommon: (String) -> Bool
  /// Whether the dictionary the keyboard knows already holds the word.
  var isKnown: (String) -> Bool = { _ in false }

  static let maxFixesPerTake = 3
  static let maxWordsPerFix = 3
  static let maxFixLength = 40
  static let minWordLength = 3
  /// Same ratio as the app's note learning and the desktop's.
  static let maxDistanceRatio = 0.65
  static let maxTokensCompared = 600

  func fixes(raw: String, cleaned: String, edited: String) -> [Fix] {
    let before = Self.tokens(cleaned)
    let after = Array(Self.tokens(edited).prefix(Self.maxTokensCompared))
    guard !before.isEmpty, !after.isEmpty, before != after else { return [] }
    let hunks = Self.hunks(before, after)
    let changed = hunks.reduce(0) { $0 + $1.removed.count }
    // A rewrite is a change of content, not a spelling fix.
    guard changed * 2 <= before.count else { return [] }
    let rawLower = Self.tokens(raw).map { $0.lowercased() }

    var result: [Fix] = []
    var seen = Set<String>()
    for hunk in hunks {
      guard (1...Self.maxWordsPerFix).contains(hunk.removed.count),
        (1...Self.maxWordsPerFix).contains(hunk.added.count)
      else { continue }
      let word = hunk.added.joined(separator: " ")
      let typed = hunk.removed.joined(separator: " ")
      guard Self.isCandidateShape(word), seen.insert(word.lowercased()).inserted else { continue }
      if word.lowercased() == typed.lowercased(), !Self.hasInnerCapital(word) { continue }
      if hunk.added.allSatisfy(isCommon) || isKnown(word) { continue }
      if Self.contains(rawLower, run: hunk.added.map { $0.lowercased() }) {
        result.append(Fix(word: word, reason: "cleanup"))
      } else if Self.closeEnough(word, typed) {
        result.append(Fix(word: word, reason: "speech"))
      }
      if result.count == Self.maxFixesPerTake { break }
    }
    return result
  }

  // MARK: Words

  /// Whitespace-separated words without the punctuation around them. A token with an address
  /// or link in it stays whole, so it can be told apart and refused.
  static func tokens(_ text: String) -> [String] {
    text.split(whereSeparator: { $0.isWhitespace }).compactMap { piece in
      let word = String(piece)
      if word.contains("@") || word.contains("://") { return word }
      let trimmed = word.trimmingCharacters(in: CharacterSet.letters.union(.decimalDigits).inverted)
      return trimmed.isEmpty ? nil : trimmed
    }
  }

  static func isCandidateShape(_ word: String) -> Bool {
    word.count >= minWordLength && word.count <= maxFixLength
      && word.contains(where: \.isLetter) && !word.contains("@") && !word.contains("://")
  }

  /// OpenWhispr, iPhone: a capital after the first letter, which a case-only change keeps.
  static func hasInnerCapital(_ word: String) -> Bool {
    word.dropFirst().contains(where: \.isUppercase)
  }

  private static func contains(_ haystack: [String], run: [String]) -> Bool {
    guard !run.isEmpty, haystack.count >= run.count else { return false }
    for start in 0...(haystack.count - run.count) where Array(haystack[start..<(start + run.count)]) == run {
      return true
    }
    return false
  }

  private static func closeEnough(_ word: String, _ typed: String) -> Bool {
    let a = word.lowercased().replacingOccurrences(of: " ", with: "")
    let b = typed.lowercased().replacingOccurrences(of: " ", with: "")
    let longest = max(a.count, b.count)
    guard longest > 0 else { return false }
    return Double(distance(a, b)) / Double(longest) <= maxDistanceRatio
  }

  static func distance(_ a: String, _ b: String) -> Int {
    let x = Array(a), y = Array(b)
    if x.isEmpty { return y.count }
    if y.isEmpty { return x.count }
    var previous = Array(0...y.count)
    for i in 1...x.count {
      var current = [i] + Array(repeating: 0, count: y.count)
      for j in 1...y.count {
        current[j] = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (x[i - 1] == y[j - 1] ? 0 : 1))
      }
      previous = current
    }
    return previous[y.count]
  }

  // MARK: Alignment

  struct Hunk: Equatable {
    var removed: [String]
    var added: [String]
  }

  /// The runs of words that differ between two texts, from a longest common subsequence.
  static func hunks(_ a: [String], _ b: [String]) -> [Hunk] {
    var table = Array(repeating: Array(repeating: 0, count: b.count + 1), count: a.count + 1)
    for i in stride(from: a.count - 1, through: 0, by: -1) {
      for j in stride(from: b.count - 1, through: 0, by: -1) {
        table[i][j] = a[i] == b[j] ? table[i + 1][j + 1] + 1 : max(table[i + 1][j], table[i][j + 1])
      }
    }
    var hunks: [Hunk] = []
    var current = Hunk(removed: [], added: [])
    func flush() {
      if !current.removed.isEmpty || !current.added.isEmpty { hunks.append(current) }
      current = Hunk(removed: [], added: [])
    }
    var i = 0, j = 0
    while i < a.count || j < b.count {
      if i < a.count, j < b.count, a[i] == b[j] {
        flush()
        i += 1
        j += 1
      } else if j < b.count, i == a.count || table[i][j + 1] >= table[i + 1][j] {
        current.added.append(b[j])
        j += 1
      } else {
        current.removed.append(a[i])
        i += 1
      }
    }
    flush()
    return hunks
  }
}
