import Foundation

/// A dictation translation target, as the app writes it to the App Group (registry code and label).
struct TranslationLanguage: Equatable, Decodable {
  let code: String
  let label: String
}

struct InsertedTake: Equatable {
  let documentID: UUID
  let lead: String
  let corrected: String
  let raw: String
  let tone: String
  var contextBefore: String
  let contextAfter: String
  var showsRaw = false

  func isAtCaret(documentID: UUID?, contextBefore: String?, contextAfter: String?) -> Bool {
    documentID == self.documentID
      && (contextBefore ?? "").unicodeScalars.elementsEqual(self.contextBefore.unicodeScalars)
      && (contextAfter ?? "").unicodeScalars.elementsEqual(self.contextAfter.unicodeScalars)
  }

  var inField: String { lead + (showsRaw ? raw : corrected) }
}

struct TakeSwap: Equatable {
  let deleteCount: Int
  let insert: String
  let take: InsertedTake
}

/// What the keyboard's options menu shows, kept UIKit-free so it can be tested with plain swiftc.
enum KeyboardOptionsMenu {
  static let maxRecents = 3

  struct TranslateSection: Equatable {
    /// nil = Off.
    let selected: String?
    let recents: [TranslationLanguage]
    let all: [TranslationLanguage]
    let locked: Bool
  }

  static func rawSwap(
    choosing tone: String, take: InsertedTake?, documentID: UUID?, contextBefore: String?,
    contextAfter: String?, hasSelection: Bool
  ) -> TakeSwap? {
    guard let take, !hasSelection, let contextBefore,
          take.isAtCaret(documentID: documentID, contextBefore: contextBefore, contextAfter: contextAfter) else { return nil }
    let wantsRaw = tone == "raw"
    guard wantsRaw != take.showsRaw, wantsRaw || tone == take.tone else { return nil }
    let current = take.inField
    guard contextBefore.unicodeScalars.reversed().starts(with: current.unicodeScalars.reversed()) else { return nil }
    var swapped = take
    swapped.showsRaw = wantsRaw
    let head = String(String.UnicodeScalarView(contextBefore.unicodeScalars.dropLast(current.unicodeScalars.count)))
    // Backspace removes grapheme clusters, so a boundary shared with adjacent text is unsafe.
    func standsAlone(_ text: String) -> Bool {
      let after = contextAfter ?? ""
      return Array(head + text + after) == Array(head) + Array(text) + Array(after)
    }
    guard standsAlone(current), standsAlone(swapped.inField) else { return nil }
    swapped.contextBefore = head + swapped.inField
    return TakeSwap(deleteCount: current.count, insert: swapped.inField, take: swapped)
  }

  static func decodeLanguages(_ json: String?) -> [TranslationLanguage] {
    decode(json) ?? []
  }

  static func decodeRecents(_ json: String?) -> [String] {
    decode(json) ?? []
  }

  /// A stored code the app no longer lists (or translation being unavailable) reads as Off, so the
  /// keyboard never translates into a language the user can't see or change.
  static func effectiveTarget(stored: String?, languages: [TranslationLanguage], applicable: Bool) -> String? {
    guard applicable, let stored, languages.contains(where: { $0.code == stored }) else { return nil }
    return stored
  }

  static func translateSection(
    stored: String?, languages: [TranslationLanguage], recents: [String], applicable: Bool
  ) -> TranslateSection {
    let recentLanguages = recents
      .compactMap { code in languages.first { $0.code == code } }
      .prefix(maxRecents)
    return TranslateSection(
      selected: effectiveTarget(stored: stored, languages: languages, applicable: applicable),
      recents: Array(recentLanguages),
      all: languages,
      locked: !applicable)
  }

  static func recentsAfterSelecting(_ code: String, current: [String]) -> [String] {
    Array(([code] + current.filter { $0 != code }).prefix(maxRecents))
  }

  /// "es" → "ES", "zh-CN" → "ZH": the base language only, so the badge stays short.
  static func badge(for target: String?) -> String? {
    guard let target else { return nil }
    let base = target.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
    return String(base.prefix(3)).uppercased()
  }

  private static func decode<T: Decodable>(_ json: String?) -> T? {
    guard let data = json?.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }
}
