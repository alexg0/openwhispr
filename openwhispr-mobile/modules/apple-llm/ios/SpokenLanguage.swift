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
    Script(ranges: [0x0041...0x024F], unspaced: false),  // Latin
    Script(ranges: [0x0370...0x03FF], unspaced: false),  // Greek
    Script(ranges: [0x0400...0x052F], unspaced: false),  // Cyrillic
    Script(ranges: [0x0590...0x05FF], unspaced: false),  // Hebrew
    Script(ranges: [0x0600...0x06FF], unspaced: false),  // Arabic
    Script(ranges: [0x0900...0x097F], unspaced: false),  // Devanagari
    Script(ranges: [0x1100...0x11FF, 0xAC00...0xD7AF, 0x3130...0x318F], unspaced: false),  // Hangul
    Script(ranges: [0x0E00...0x0E7F], unspaced: true),  // Thai
    Script(ranges: [0x3040...0x30FF, 0x4E00...0x9FFF], unspaced: true),  // Japanese and Chinese
  ]

  private static func scriptIndex(of scalar: Unicode.Scalar) -> Int? {
    guard scalar.properties.isAlphabetic else { return nil }
    return scripts.firstIndex { $0.ranges.contains { $0.contains(scalar.value) } }
  }

  // Empty when unsure of any part. A list can be partial: it misses switches within one script
  // inside a sentence.
  static func names(in text: String) -> [String] {
    codes(in: text).map { Locale(identifier: "en").localizedString(forIdentifier: $0) ?? $0 }
  }

  // The same languages as BCP 47 codes, which the model's locale support check takes.
  static func codes(in text: String) -> [String] {
    var letters: [Int: Int] = [:]
    var words: [Int: Int] = [:]
    var order: [Int] = []
    var inWord: Int?
    for scalar in text.unicodeScalars {
      if let script = scriptIndex(of: scalar) {
        if letters[script] == nil { order.append(script) }
        letters[script, default: 0] += 1
        if inWord != script { words[script, default: 0] += 1 }
        inWord = script
      } else if scalar != "'" && scalar != "\u{2019}" && !scalar.properties.isAlphabetic {
        inWord = nil
      }
    }

    let spoken = order.filter { script in
      scripts[script].unspaced
        ? letters[script, default: 0] >= minimumLettersPerUnspacedScript
        : words[script, default: 0] >= minimumWordsPerScript
    }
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
