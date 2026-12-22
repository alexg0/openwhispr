import Foundation
import NaturalLanguage

// Names the language or languages of a transcript, in English, so the cleanup instructions can name
// them: Apple's model translates some speech (German) into English unless its language is named.
enum SpokenLanguage {
  // A wrong name makes the model translate into it, so a doubtful guess is no answer.
  private static let minimumConfidence = 0.9
  // One foreign name or term in another script doesn't make speech mixed.
  private static let minimumWordsPerScript = 2

  // Scripts the check tells apart. When two or more qualify, the recognizer, which reports only the
  // dominant language of mixed speech at full confidence, is given each script's slice on its own.
  // Unspaced scripts have no words to count, so they count letters.
  private struct Script {
    let ranges: [ClosedRange<UInt32>]
    let unspaced: Bool
  }
  private static let minimumLettersPerUnspacedScript = 4
  private static let scripts: [Script] = [
    Script(ranges: [0x0041...0x024F, 0x1E00...0x1EFF], unspaced: false),  // Latin
    Script(ranges: [0x0370...0x03FF, 0x1F00...0x1FFF], unspaced: false),  // Greek
    Script(ranges: [0x0400...0x052F, 0x1C80...0x1C8F, 0x2DE0...0x2DFF, 0xA640...0xA69F], unspaced: false),  // Cyrillic
    Script(ranges: [0x0530...0x058F], unspaced: false),  // Armenian
    Script(ranges: [0x0590...0x05FF, 0xFB1D...0xFB4F], unspaced: false),  // Hebrew
    Script(ranges: [0x0600...0x06FF, 0x0750...0x077F, 0x08A0...0x08FF, 0xFB50...0xFDFF, 0xFE70...0xFEFF], unspaced: false),  // Arabic
    Script(ranges: [0x0900...0x097F], unspaced: false),  // Devanagari
    Script(ranges: [0x0980...0x09FF], unspaced: false),  // Bengali
    Script(ranges: [0x0A00...0x0A7F], unspaced: false),  // Gurmukhi
    Script(ranges: [0x0A80...0x0AFF], unspaced: false),  // Gujarati
    Script(ranges: [0x0B00...0x0B7F], unspaced: false),  // Odia
    Script(ranges: [0x0B80...0x0BFF], unspaced: false),  // Tamil
    Script(ranges: [0x0C00...0x0C7F], unspaced: false),  // Telugu
    Script(ranges: [0x0C80...0x0CFF], unspaced: false),  // Kannada
    Script(ranges: [0x0D00...0x0D7F], unspaced: false),  // Malayalam
    Script(ranges: [0x0D80...0x0DFF], unspaced: false),  // Sinhala
    Script(ranges: [0x10A0...0x10FF], unspaced: false),  // Georgian
    Script(ranges: [0x1200...0x139F], unspaced: false),  // Ethiopic
    Script(ranges: [0x1100...0x11FF, 0xAC00...0xD7AF, 0x3130...0x318F], unspaced: false),  // Hangul
    Script(ranges: [0x0E00...0x0E7F], unspaced: true),  // Thai
    Script(ranges: [0x0E80...0x0EFF], unspaced: true),  // Lao
    Script(ranges: [0x0F00...0x0FFF], unspaced: true),  // Tibetan
    Script(ranges: [0x1000...0x109F], unspaced: true),  // Myanmar
    Script(ranges: [0x1780...0x17FF], unspaced: true),  // Khmer
    Script(ranges: [0x3040...0x30FF, 0x31F0...0x31FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xFF66...0xFF9F], unspaced: true),  // Japanese and Chinese, halfwidth kana included
  ]

  private static func scriptIndex(of scalar: Unicode.Scalar) -> Int? {
    guard scalar.properties.isAlphabetic else { return nil }
    return scripts.firstIndex { $0.ranges.contains { $0.contains(scalar.value) } }
  }

  // The listed scripts that have at least one letter in the text. A reply that drops one of a
  // take's scripts has translated part of it, whatever language the recognizer then names.
  // Hiragana, Katakana and Han are told apart here, as the app's check tells them apart: Japanese
  // that loses its kana to a Chinese rendering keeps its Han and must still fail. The prolonged
  // sound mark belongs to no script of its own, and the app's check skips it the same way.
  private static let kanaAndHan: [(id: Int, ranges: [ClosedRange<UInt32>])] = [
    (1000, [0x3040...0x309F]),
    (1001, [0x30A0...0x30FB, 0x30FD...0x30FF, 0x31F0...0x31FF, 0xFF66...0xFF9F]),
    (1002, [0x3400...0x4DBF, 0x4E00...0x9FFF]),
  ]
  // The prolonged sound mark and the halfwidth voicing marks, which the app's check skips as well.
  private static let markOfNoScript: Set<UInt32> = [0x30FC, 0xFF70, 0xFF9E, 0xFF9F]
  static func scripts(in text: String) -> Set<Int> {
    Set(text.unicodeScalars.compactMap { scalar -> Int? in
      guard scalar.properties.isAlphabetic, !markOfNoScript.contains(scalar.value) else { return nil }
      if let fine = kanaAndHan.first(where: { $0.ranges.contains { $0.contains(scalar.value) } }) {
        return fine.id
      }
      return scriptIndex(of: scalar)
    })
  }

  // Empty when unsure of any part, or when a letter belongs to a script this can't tell apart. A list can be partial: it misses switches within one script
  // inside a sentence.
  static func names(in text: String) -> [String] {
    codes(in: text).map { Locale(identifier: "en").localizedString(forIdentifier: $0) ?? $0 }
  }

  // The scripts the text really speaks in, by the recognizer's measure: a spaced script needs two
  // words, an unspaced one four letters. Nil when a letter belongs to a script that can't be told.
  private static func spokenScripts(in text: String) -> [Int]? {
    var letters: [Int: Int] = [:]
    var words: [Int: Int] = [:]
    var order: [Int] = []
    var inWord: Int?
    for scalar in text.unicodeScalars {
      if scalar.properties.isAlphabetic && scriptIndex(of: scalar) == nil { return nil }
      if let script = scriptIndex(of: scalar) {
        if letters[script] == nil { order.append(script) }
        letters[script, default: 0] += 1
        if inWord != script { words[script, default: 0] += 1 }
        inWord = script
      } else if scalar != "'" && scalar != "\u{2019}" && !scalar.properties.isAlphabetic {
        inWord = nil
      }
    }
    return order.filter { script in
      scripts[script].unspaced
        ? letters[script, default: 0] >= minimumLettersPerUnspacedScript
        : words[script, default: 0] >= minimumWordsPerScript
    }
  }

  /// How many writing systems the text really speaks in; nil when a letter can't be classified.
  static func spokenGroupCount(in text: String) -> Int? { spokenScripts(in: text)?.count }

  // The words a take is made of, case-folded: a run of letters in a spaced script is one word (an
  // apostrophe inside it stays) and every letter of an unspaced script is its own unit, since those
  // scripts have no spaces to cut at. The app's `lexicalUnits` mirrors this.
  static func lexicalUnits(in text: String) -> [String] {
    var units: [String] = []
    var word = String.UnicodeScalarView()
    func flush() {
      if !word.isEmpty { units.append(String(word)) }
      word = String.UnicodeScalarView()
    }
    for scalar in text.precomposedStringWithCanonicalMapping.lowercased().unicodeScalars {
      if markOfNoScript.contains(scalar.value) { continue }
      if scalar.properties.generalCategory == .nonspacingMark
        || scalar.properties.generalCategory == .spacingMark
        || scalar.properties.generalCategory == .enclosingMark
      {
        if !word.isEmpty { word.append(scalar) }
      } else if scalar.properties.isAlphabetic {
        if let index = scriptIndex(of: scalar), scripts[index].unspaced {
          flush()
          units.append(String(Character(scalar)))
        } else {
          word.append(scalar)
        }
      } else if scalar == "'" || scalar == "\u{2019}", !word.isEmpty {
        word.append("'")
      } else {
        flush()
      }
    }
    flush()
    return units
  }

  // The same languages as BCP 47 codes, which the model's locale support check takes.
  static func codes(in text: String) -> [String] {
    guard let spoken = spokenScripts(in: text) else { return [] }
    // A slice keeps the text's punctuation and drops other scripts' letters, so its sentences are
    // still found; a word of a script left out is not read as part of another one.
    let parts = spoken.count > 1 ? spoken.map { slice(of: text, script: $0) } : [text]

    var codes: [String] = []
    for part in parts {
      guard let whole = code(of: part) else { return [] }
      if !codes.contains(whole) { codes.append(whole) }
      // The recognizer names only the dominant language of a part, so a sentence of another
      // language in the same script is looked at on its own.
      for sentence in sentences(of: part) {
        if let other = code(of: sentence), !codes.contains(other) { codes.append(other) }
      }
      // A switch inside one sentence is no sentence of its own, so every run of a few words is
      // named too. A short run names a language only when it is sure.
      for window in windows(of: part) {
        if let other = code(of: window), !codes.contains(other) { codes.append(other) }
      }
    }
    return codes
  }

  private static func slice(of text: String, script: Int) -> String {
    var out = String.UnicodeScalarView()
    for scalar in text.unicodeScalars {
      if let own = scriptIndex(of: scalar), own != script {
        out.append(" ")
      } else {
        out.append(scalar)
      }
    }
    return String(out)
  }

  // Sentences long enough to name a language; shorter ones are borrowed words or fragments.
  private static let minimumWordsPerSentence = 4

  private static func sentences(of text: String) -> [String] {
    let tokenizer = NLTokenizer(unit: .sentence)
    tokenizer.string = text
    var found: [String] = []
    tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
      let sentence = String(text[range])
      let words = sentence.split(whereSeparator: { !$0.isLetter && $0 != "'" && $0 != "’" })
      if words.count >= minimumWordsPerSentence { found.append(sentence) }
      return true
    }
    return found
  }

  // Overlapping runs of words, so a clause in another language of the same script is read on its
  // own even when the sentence around it is named for the dominant language.
  private static let windowWords = 6
  private static let windowStride = 2

  private static func windows(of text: String) -> [String] {
    let words = text.split(whereSeparator: { !$0.isLetter && $0 != "'" && $0 != "\u{2019}" })
    guard words.count > windowWords else { return [] }
    var found: [String] = []
    var start = 0
    while start + windowWords <= words.count {
      found.append(words[start..<start + windowWords].joined(separator: " "))
      start += windowStride
    }
    return found
  }

  private static func code(of text: String) -> String? {
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    guard let best = recognizer.languageHypotheses(withMaximum: 1).first,
      best.value >= minimumConfidence
    else { return nil }
    return best.key.rawValue
  }
}
