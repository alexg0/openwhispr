import Foundation

/// Follows one dictated take in its field while the user edits it, so `TakeFixJudge` can see what
/// was fixed. iOS shows a keyboard only the text just before and after the caret, so the take is
/// found by the words around it (its anchors) and read as whatever lies between them. Nothing is
/// stored or logged: the edited text lives in memory until the watch ends, and only the words the
/// judge picks leave.
struct TakeWatch {
  static let anchorLength = 24
  static let lifetime: TimeInterval = 600
  /// A quiet keyboard this long has left the text as the user means it.
  static let restDelay: TimeInterval = 1.5
  /// The longest stretch of the field read, so a long take or field cannot stall a key.
  static let maxRegionLength = 4000

  let documentID: UUID
  private(set) var cleaned: String
  let raw: String
  let anchorBefore: String
  let anchorAfter: String
  let startedAt: TimeInterval
  /// The last version read at a whole word, never one taken mid-backspace.
  private(set) var latest: String

  /// A watch for a take just typed, or nil when iOS did not show it whole: both anchors and the
  /// take itself must read back from the field exactly once.
  init?(documentID: UUID?, cleaned: String, raw: String,
        contextBefore: String?, contextAfter: String?, now: TimeInterval) {
    guard let documentID, let contextBefore, contextBefore.hasSuffix(cleaned), !cleaned.isEmpty else { return nil }
    let head = String(contextBefore.dropLast(cleaned.count))
    let tail = contextAfter ?? ""
    self.documentID = documentID
    self.cleaned = cleaned
    self.raw = raw
    anchorBefore = String(head.suffix(Self.anchorLength))
    anchorAfter = String(tail.prefix(Self.anchorLength))
    startedAt = now
    latest = cleaned
    guard Self.region(before: contextBefore, after: tail, anchorBefore: anchorBefore, anchorAfter: anchorAfter) == cleaned
    else { return nil }
  }

  enum Observation: Equatable {
    case following
    /// The anchors are gone or repeated, the field changed, or the time ran out: judge `latest`.
    case ended
  }

  /// Reads the field. `stable` is true when the keyboard has rested or the last key ended a word.
  mutating func observe(documentID: UUID?, before: String?, after: String?, stable: Bool,
                        now: TimeInterval) -> Observation {
    guard documentID == self.documentID, now - startedAt < Self.lifetime, let before else { return .ended }
    let trailing = after ?? ""
    guard let region = Self.region(before: before, after: trailing, anchorBefore: anchorBefore,
                                   anchorAfter: anchorAfter)
    else { return .ended }
    // A caret inside a word means the user is mid-edit: that text is not a finished word yet.
    let midWord = (before.last?.isLetter ?? false) && (trailing.first?.isLetter ?? false)
    if stable, !midWord { latest = region }
    return .following
  }

  /// A Raw swap or its undo replaces the take with other text on purpose: that is a tone change,
  /// not a fix, so the new text becomes the starting point.
  mutating func restart(with text: String) {
    cleaned = text
    latest = text
  }

  /// What the user left of the take, or nil when it was not changed.
  var edited: String? { latest == cleaned ? nil : latest }

  /// The text between the anchors, when each anchor stands exactly once in the field around the
  /// caret. An empty anchor stands for the start or end of what the keyboard can see.
  static func region(before: String, after: String, anchorBefore: String, anchorAfter: String) -> String? {
    let field = before + after
    var start = field.startIndex
    if !anchorBefore.isEmpty {
      guard let found = uniqueRange(of: anchorBefore, in: field) else { return nil }
      start = found.upperBound
    }
    var end = field.endIndex
    if !anchorAfter.isEmpty {
      guard let found = uniqueRange(of: anchorAfter, in: field), found.lowerBound >= start else { return nil }
      end = found.lowerBound
    }
    guard start <= end else { return nil }
    let region = String(field[start..<end])
    return region.count > maxRegionLength ? nil : region
  }

  private static func uniqueRange(of needle: String, in text: String) -> Range<String.Index>? {
    guard let first = text.range(of: needle) else { return nil }
    if text.range(of: needle, range: first.upperBound..<text.endIndex) != nil { return nil }
    // Overlapping repeats ("aa" in "aaa") count as repeats.
    if text.range(of: needle, range: text.index(after: first.lowerBound)..<text.endIndex) != nil { return nil }
    return first
  }
}
