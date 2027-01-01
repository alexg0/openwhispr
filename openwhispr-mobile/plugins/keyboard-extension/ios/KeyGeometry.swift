import Foundation

/// The languages the keyboard types in. Separate from the dictation language.
enum TypingLanguage: String, CaseIterable {
  case english = "en"
  case german = "de"
  case spanish = "es"
  case french = "fr"
  /// Simplified Chinese, typed as pinyin on the QWERTY keys.
  case chinese = "zh"
  case russian = "ru"
  case ukrainian = "uk"

  /// The primary BCP-47 language subtag ("fr-CA" → "fr", "frr-DE" → "frr").
  static func from(identifier: String) -> TypingLanguage? {
    guard let subtag = identifier.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first else {
      return nil
    }
    guard let language = TypingLanguage(rawValue: String(subtag)) else { return nil }
    // The Chinese word list is Simplified only: Traditional scripts and regions keep English,
    // while explicit Simplified locales in those regions (e.g. zh-Hans-HK) still get Chinese.
    if language == .chinese {
      let tags = identifier.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).dropFirst()
      if tags.contains("hant") { return nil }
      if !tags.contains("hans"), tags.contains(where: { ["tw", "hk", "mo"].contains($0) }) { return nil }
    }
    return language
  }

  /// Whether the letters typed are a reading (pinyin) that the keyboard turns into the
  /// words, rather than the words themselves.
  var composesReadings: Bool { self == .chinese }

  /// The languages typed letter by letter, whose words are what the keys spell.
  static let alphabetic = allCases.filter { !$0.composesReadings }

  /// The first of the user's preferred languages the keyboard has a word list for, else
  /// English.
  static func preferred(from identifiers: [String] = Locale.preferredLanguages) -> TypingLanguage {
    for identifier in identifiers {
      if let language = TypingLanguage.from(identifier: identifier) { return language }
    }
    return .english
  }

  /// The Latin layout this language usually has. Russian and Ukrainian draw their own rows
  /// whatever the layout (`drawsLatinLayout`); QWERTY is what they keep for the Latin languages.
  var defaultLayout: KeyLayoutKind {
    switch self {
    case .english, .spanish, .russian, .ukrainian, .chinese: return .qwerty
    case .german: return .qwertz
    case .french: return .azerty
    }
  }

  /// The layout this language usually has where `identifiers` says the user is: French is
  /// typed on QWERTY in Canada and on QWERTZ in Switzerland.
  func defaultLayout(from identifiers: [String]) -> KeyLayoutKind {
    guard self == .french,
      let identifier = identifiers.first(where: { TypingLanguage.from(identifier: $0) == .french })
    else { return defaultLayout }
    let region = Locale(identifier: identifier).region?.identifier.uppercased()
    switch region {
    case "CA": return .qwerty
    case "CH": return .qwertz
    default: return .azerty
    }
  }

  /// Whether the keyboard draws the chosen QWERTY, QWERTZ or AZERTY rows for this language.
  /// Russian and Ukrainian have their ЙЦУКЕН rows on every layout setting, and keep the setting
  /// for the Latin languages.
  var drawsLatinLayout: Bool { self != .russian && self != .ukrainian }

  /// Whether the word list files a word under its letters without their accents (ñ aside):
  /// the Spanish and French keyboards have no accent keys, so "ete" is how "été" is typed.
  /// Russian files ё under е, which is how most Russian text writes it and how ё is typed
  /// without holding е.
  var foldsAccents: Bool { self == .spanish || self == .french || self == .russian }

  /// Whether a word typed without its folded letter is that word as written. Russian may leave
  /// ё out ("еще", "все"), and "все" is a word of its own beside "всё": without ё the keyboard
  /// can't tell which was meant, so it changes neither into the other.
  var foldedLettersOptional: Bool { self == .russian }

  /// French words written before a vowel with an apostrophe in place of their last letter,
  /// without the apostrophe. Each is a word of its own in the French word list ("l'"), and
  /// what follows it is the next word. Kept in step with tools/build-lexicon.py.
  static let frenchElisions: Set<String> = [
    "l", "d", "j", "n", "s", "c", "m", "t", "qu", "jusqu", "lorsqu", "puisqu", "quoiqu", "quelqu", "presqu",
  ]

  /// Whether ß is written ss where the phone is set to: German in Switzerland and Liechtenstein.
  func writesDoubleS(in region: String?) -> Bool {
    self == .german && ["CH", "LI"].contains(region?.uppercased())
  }

  var elisions: Set<String> { self == .french ? TypingLanguage.frenchElisions : [] }

  /// The apostrophe the word list writes words with: in Ukrainian the modifier letter ʼ
  /// (U+02BC) that Apple's Ukrainian key types, inside words ("мʼясо", "обʼєкт"); in the
  /// others the straight one, which a smart quote ’ stands for.
  var apostrophe: Character { self == .ukrainian ? KeyRows.ukrainianApostrophe : "'" }

  /// Whether `character` is an apostrophe a word typed in this language may hold: ' and the
  /// smart quote ’ it becomes, and in Ukrainian also ʼ, the one its key types.
  func isApostrophe(_ character: Character) -> Bool {
    character == "'" || character == "\u{2019}" || (self == .ukrainian && character == KeyRows.ukrainianApostrophe)
  }

  /// A typed word with its apostrophes written as the word list writes them.
  func withLexiconApostrophes(_ word: String) -> String {
    switch self {
    case .ukrainian:
      guard word.contains(where: { $0 == "'" || $0 == "\u{2019}" }) else { return word }
      return String(word.map { $0 == "'" || $0 == "\u{2019}" ? KeyRows.ukrainianApostrophe : $0 })
    default:
      return word.contains("\u{2019}") ? word.replacingOccurrences(of: "\u{2019}", with: "'") : word
    }
  }

  /// The quotation marks the suggestion bar offers around a quoted word.
  var quotes: (open: String, close: String) {
    switch self {
    case .english, .chinese: return ("\u{201C}", "\u{201D}")
    case .german: return ("\u{201E}", "\u{201C}")
    case .spanish, .french, .russian, .ukrainian: return ("\u{00AB}", "\u{00BB}")
    }
  }
}

enum KeyLayoutKind: String, CaseIterable {
  case qwerty
  case qwertz
  /// QWERTZ whose German rows keep to ten keys, the umlauts held on a, o and u; Apple's
  /// "Deutsch (QWERTZ) ohne Umlaute". The same as `qwertz` in every other language.
  case qwertzWithoutUmlauts = "qwertz_no_umlauts"
  case azerty
}

/// The letter rows a language and layout draw, as Apple's keyboards for that language do.
/// German has umlaut keys on any layout but the one named for lacking them (ß is always typed
/// by holding s) and Spanish an ñ key after the home row. French has no accent keys; its
/// AZERTY has an apostrophe key after n, for the elisions ("l'", "qu'") French is full of.
/// Russian is ЙЦУКЕН on any layout, ё typed by holding е and ъ by holding ь. Ukrainian is its
/// own ЙЦУКЕН on any layout, every letter on a key of its own and an apostrophe key after є.
enum KeyRows {
  static func letters(language: TypingLanguage, layout: KeyLayoutKind) -> [[Character]] {
    let top: [Character], home: [Character]
    var bottom: [Character]
    switch layout {
    case .qwerty: (top, home, bottom) = (Array("qwertyuiop"), Array("asdfghjkl"), Array("zxcvbnm"))
    case .qwertz, .qwertzWithoutUmlauts: (top, home, bottom) = (Array("qwertzuiop"), Array("asdfghjkl"), Array("yxcvbnm"))
    case .azerty: (top, home, bottom) = (Array("azertyuiop"), Array("qsdfghjklm"), Array("wxcvbn"))
    }
    switch language {
    case .english, .chinese: return [top, home, bottom]
    case .german where layout == .qwertzWithoutUmlauts: return [top, home, bottom]
    case .german: return [top + ["ü"], home + ["ö", "ä"], bottom]
    case .spanish: return [top, home + ["ñ"], bottom]
    case .french:
      if layout == .azerty { bottom.append(KeyRows.apostrophe) }
      return [top, home, bottom]
    case .russian: return russian
    case .ukrainian: return ukrainian
    }
  }

  /// Apple's Russian rows: eleven keys on the top two, nine beside shift and delete.
  static let russian: [[Character]] = [Array("йцукенгшщзх"), Array("фывапролджэ"), Array("ячсмитьбю")]

  /// Apple's Ukrainian rows: twelve keys on the top two, ї after х and є after ж with
  /// the apostrophe beside it, and ten beside shift and delete, ending in ґ. Ukrainian has
  /// none of ы, э, ъ and ё, and nothing is held on its letters.
  static let ukrainian: [[Character]] = [
    Array("йцукенгшщзхї"), Array("фівапролджє") + [ukrainianApostrophe], Array("ячсмитьбюґ"),
  ]

  /// What Apple's Ukrainian apostrophe key types: the modifier letter ʼ (U+02BC), which
  /// Unicode recommends for the Ukrainian apostrophe since it is part of the word.
  static let ukrainianApostrophe: Character = "\u{02BC}"

  /// The one key on the letter rows that is no letter (French AZERTY).
  static let apostrophe: Character = "'"

  /// Swiss French rows: è, é and à where a German keyboard has ü, ö and ä, as on the Swiss
  /// physical keyboard. Swiss German users pick German, whose keys are the same.
  static func swissFrenchLetters(layout: KeyLayoutKind) -> [[Character]] {
    let plain = letters(language: .english, layout: layout)
    return [plain[0] + ["è"], plain[1] + ["é", "à"], plain[2]]
  }

  /// What holding a key offers, the key's own letter left out. The first entry is what a
  /// plain hold-and-release picks on Apple's keyboard when it differs from the key.
  static func accents(
    for letter: Character, hasDedicatedUmlauts: Bool, language: TypingLanguage? = nil
  ) -> [Character] {
    // The accents the language writes come first, in the order Apple's keyboard for it has
    // them, so the commonest is the nearest; the rest follow as everywhere.
    let first: [Character: String]
    switch language {
    case .german where !hasDedicatedUmlauts: first = ["a": "ä", "o": "ö", "u": "ü"]
    case .spanish: first = ["a": "á", "e": "é", "i": "í", "o": "ó", "u": "úü", "n": "ñ"]
    case .french: first = ["a": "àâæ", "c": "ç", "e": "éèêë", "i": "îï", "o": "ôœ", "u": "ùûü", "y": "ÿ"]
    // The only letters missing from the Russian rows; nothing else is held there.
    case .russian: return ["е": ["ё"], "ь": ["ъ"]][letter] ?? []
    // Ukrainian holds nothing on its letters; its apostrophe key offers the other apostrophes.
    case .ukrainian: return letter == ukrainianApostrophe ? Array("'\u{2019}\u{2018}`") : []
    default: first = [:]
    }
    let leading = Array(first[letter] ?? "")
    if !leading.isEmpty {
      let rest = accents(for: letter, hasDedicatedUmlauts: hasDedicatedUmlauts).filter { !leading.contains($0) }
      // ñ has a key of its own on the Spanish rows.
      return (letter == "n" && language == .spanish ? [] : leading) + rest
    }
    let table: [Character: String] = [
      "a": "àáâäæãåā", "c": "çćč", "e": "èéêëēėę", "i": "îïíīįì", "l": "ł", "n": "ñń",
      "o": "ôöòóœøōõ", "s": "ßśš", "u": "ûüùúū", "y": "ÿ", "z": "žźż", "'": "\u{2019}\u{2018}`",
    ]
    let accents = Array(table[letter] ?? "")
    // German already has these on its letter rows.
    return hasDedicatedUmlauts ? accents.filter { !"äöü".contains($0) } : accents
  }
}

/// Where the letter keys are, in points. The engines read only this, so they work the same
/// on the real keyboard (centres taken from the laid-out keys) and in the benchmarks
/// (nominal centres).
struct KeyGeometry {
  /// Key centres by lower-case letter.
  let centres: [Character: CGPoint]
  /// Distance between neighbouring key centres in a row.
  let pitch: CGFloat
  /// A key's drawn size.
  let keySize: CGSize
  /// Distance between row centres.
  let rowPitch: CGFloat

  init(
    centres: [Character: CGPoint], pitch: CGFloat, keySize: CGSize, rowPitch: CGFloat, language: TypingLanguage
  ) {
    self.centres = centres
    self.pitch = pitch
    self.keySize = keySize
    self.rowPitch = rowPitch
    var codes: [UInt16: CGPoint] = [:]
    for (letter, centre) in centres {
      if let code = String(letter).utf16.first { codes[code] = centre }
    }
    centresByCode = codes
    var held: [UInt16: UInt16] = [:]
    for letter in (language == .german ? "äöüß" : "").utf16 where codes[letter] == nil && codes[KeyGeometry.unaccented(letter)] != nil {
      held[KeyGeometry.unaccented(letter)] = letter
    }
    heldLetters = held
    heldUmlauts = held.filter { $0.value != 0xDF }
  }

  let centresByCode: [UInt16: CGPoint]
  /// Plain letter → the German letter typed by holding its key, where it has no key of its own.
  /// Empty in every other language.
  let heldLetters: [UInt16: UInt16]
  /// `heldLetters` without ß, which is written ss when its key isn't held, never one s.
  let heldUmlauts: [UInt16: UInt16]
  /// The umlauts are typed by holding a, o and u, or left for autocorrect to add.
  var lacksUmlautKeys: Bool { !heldUmlauts.isEmpty }

  /// The keyboard's portrait geometry at `width` points: Apple's 6 pt gaps, rows centred.
  static func nominal(
    language: TypingLanguage, layout: KeyLayoutKind, width: CGFloat = 402,
    keyHeight: CGFloat = 43, rowGap: CGFloat = 11
  ) -> KeyGeometry {
    let rows = KeyRows.letters(language: language, layout: layout)
    let widest = rows.map(\.count).max() ?? 10
    // Apple's German keyboard keeps the ten-key gaps and margins; its eleven keys are narrower.
    let gap: CGFloat = 6
    let margin: CGFloat = 6.5
    let keyWidth = (width - 2 * margin - CGFloat(widest - 1) * gap) / CGFloat(widest)
    let pitch = keyWidth + gap
    var centres: [Character: CGPoint] = [:]
    for (rowIndex, row) in rows.enumerated() {
      let rowWidth = CGFloat(row.count) * pitch - gap
      let start = (width - rowWidth) / 2
      for (index, letter) in row.enumerated() {
        centres[letter] = CGPoint(
          x: start + CGFloat(index) * pitch + keyWidth / 2,
          y: CGFloat(rowIndex) * (keyHeight + rowGap) + keyHeight / 2
        )
      }
    }
    return KeyGeometry(
      centres: centres, pitch: pitch, keySize: CGSize(width: keyWidth, height: keyHeight),
      rowPitch: keyHeight + rowGap, language: language
    )
  }

  /// The key a letter is typed on: itself, or the key it is an accent of (ß is on s, ъ on ь).
  static func baseKey(_ code: UInt16) -> UInt16 {
    switch code {
    case 0xDF: return 0x73  // ß → s
    case 0x44A: return 0x44C  // ъ → ь
    default: return code
    }
  }

  func centre(_ code: UInt16) -> CGPoint? {
    centresByCode[code] ?? centresByCode[KeyGeometry.baseKey(code)] ?? centresByCode[KeyGeometry.unaccented(code)]
  }

  /// ä → a and so on, for layouts without that key.
  static func unaccented(_ code: UInt16) -> UInt16 {
    switch code {
    case 0xE4: return 0x61
    case 0xF6: return 0x6F
    case 0xFC: return 0x75
    case 0xDF: return 0x73
    case 0xF1: return 0x6E  // ñ → n
    case 0x451: return 0x435  // ё → е
    default: return code
    }
  }

  /// Keys that touch: beside each other in a row, or overlapping in the row above or below.
  func areNeighbours(_ a: UInt16, _ b: UInt16) -> Bool {
    guard let first = centre(a), let second = centre(b) else { return false }
    let dx = abs(Double(first.x - second.x)) / Double(pitch)
    let dy = abs(Double(first.y - second.y)) / Double(rowPitch)
    if dy < 0.5 { return dx > 0.01 && dx <= 1.1 }
    return dy <= 1.1 && dx <= 0.8
  }

  /// Distance between two letters' keys in key pitches; nil when either has no key.
  func distance(_ a: UInt16, _ b: UInt16) -> Double? {
    guard let first = centre(a), let second = centre(b) else { return nil }
    let dx = Double(first.x - second.x), dy = Double(first.y - second.y)
    return (dx * dx + dy * dy).squareRoot() / Double(pitch)
  }
}
