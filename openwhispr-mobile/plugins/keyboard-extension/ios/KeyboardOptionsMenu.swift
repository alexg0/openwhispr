import Foundation

/// A dictation translation target, as the app writes it to the App Group (registry code and label).
struct TranslationLanguage: Equatable, Decodable {
  let code: String
  let label: String
}

/// An enabled custom style rule, as the app writes it to `keyboard_style_rules`.
struct KeyboardStyleRuleItem: Equatable, Decodable {
  let id: String
  let name: String
  let subtitle: String
  /// "default" | "preset" | "custom" | "raw"
  let mode: String
  let tone: String?
  let customStyle: String?
  let language: String?
  /// "off" disables translation; a language code translates to that target.
  let translationTarget: String?
  let translationLabel: String?

  /// Rules that only skip cleanup ("raw") or override language/translation ("default") still work
  /// even when Cloud/BYOK tone cleanup is unavailable.
  var requiresCleanupTone: Bool { mode == "preset" || mode == "custom" }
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

  static let toneItems: [(value: String, title: String)] = [
    ("default", "Balanced"),
    ("formal", "Formal"),
    ("casual", "Casual"),
    ("very_casual", "Very Casual"),
    ("excited", "Excited"),
  ]

  struct TranslateSection: Equatable {
    /// nil = Off.
    let selected: String?
    let recents: [TranslationLanguage]
    let all: [TranslationLanguage]
    let locked: Bool
  }

  struct StyleSection: Equatable {
    let activeRule: KeyboardStyleRuleItem?
    let activeTone: String
    let rules: [KeyboardStyleRuleItem]
    let toneLocked: Bool

    /// Active rule only when it actually applies under the current cleanup mode.
    var effectiveActiveRule: KeyboardStyleRuleItem? {
      guard let activeRule else { return nil }
      return (!toneLocked || !activeRule.requiresCleanupTone) ? activeRule : nil
    }

    var activeLabel: String {
      if let effectiveActiveRule { return effectiveActiveRule.name }
      if toneLocked { return "Balanced" }
      return KeyboardOptionsMenu.toneItems.first { $0.value == activeTone }?.title ?? "Balanced"
    }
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

  static func decodeStyleRules(_ json: String?) -> [KeyboardStyleRuleItem] {
    decode(json) ?? []
  }

  static func activeStyleRule(
    storedRuleId: String?, rules: [KeyboardStyleRuleItem]
  ) -> KeyboardStyleRuleItem? {
    guard let storedRuleId, !storedRuleId.isEmpty else { return nil }
    return rules.first { $0.id == storedRuleId }
  }

  static func styleSection(
    storedRuleId: String?,
    storedTone: String,
    rules: [KeyboardStyleRuleItem],
    toneApplicable: Bool
  ) -> StyleSection {
    let activeRule = activeStyleRule(storedRuleId: storedRuleId, rules: rules)
    let validTone = toneItems.contains { $0.value == storedTone } ? storedTone : "default"
    return StyleSection(
      activeRule: activeRule,
      activeTone: validTone,
      rules: rules,
      toneLocked: !toneApplicable
    )
  }

  /// A stored code the app no longer lists (or translation being unavailable) reads as Off, so the
  /// keyboard never translates into a language the user can't see or change.
  static func effectiveTarget(stored: String?, languages: [TranslationLanguage], applicable: Bool) -> String? {
    guard applicable, let stored, languages.contains(where: { $0.code == stored }) else { return nil }
    return stored
  }

  /// Resolves the effective translation target when an active custom style rule may force
  /// translation off or pick its own language.
  static func effectiveTranslation(
    storedTarget: String?,
    activeRule: KeyboardStyleRuleItem?,
    languages: [TranslationLanguage],
    applicable: Bool
  ) -> (code: String, label: String)? {
    if let ruleTarget = activeRule?.translationTarget, !ruleTarget.isEmpty {
      if ruleTarget == "off" { return nil }
      guard applicable else { return nil }
      if let listed = languages.first(where: { $0.code == ruleTarget }) {
        return (code: listed.code, label: listed.label)
      }
      if let label = activeRule?.translationLabel, !label.isEmpty {
        return (code: ruleTarget, label: label)
      }
      return nil
    }
    guard let code = effectiveTarget(stored: storedTarget, languages: languages, applicable: applicable),
      let label = languages.first(where: { $0.code == code })?.label
    else { return nil }
    return (code: code, label: label)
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

  /// True when the Options button should show its subtle active-style indicator dot.
  static func hasActiveStyleIndicator(
    activeRule: KeyboardStyleRuleItem?, tone: String, toneApplicable: Bool
  ) -> Bool {
    if let activeRule {
      return !activeRule.requiresCleanupTone || toneApplicable
    }
    return toneApplicable && tone != "default"
  }

  private static func decode<T: Decodable>(_ json: String?) -> T? {
    guard let data = json?.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }
}
