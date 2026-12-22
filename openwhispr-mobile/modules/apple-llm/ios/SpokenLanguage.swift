import Foundation
import NaturalLanguage

// Names the language or languages of a transcript, in English, so the cleanup instructions can name
// them: Apple's model translates some speech (German) into English unless its language is named.
enum SpokenLanguage {
  // A wrong name makes the model translate into it, so a doubtful guess is no answer.
  private static let minimumConfidence = 0.9
  // One foreign name or term in another script doesn't make speech mixed.
  private static let minimumWordsPerScript = 2

  // Scripts written with spaces between words. The recognizer reports only the dominant language of
  // mixed speech (at full confidence), so when two of these qualify each is looked at on its own,
  // and words in any other script, such as CJK, are then left out. Otherwise the text is judged whole.
  private static let scripts: [ClosedRange<UInt32>] = [
    0x0041...0x024F,  // Latin
    0x0370...0x03FF,  // Greek
    0x0400...0x052F,  // Cyrillic
    0x0590...0x05FF,  // Hebrew
    0x0600...0x06FF,  // Arabic
  ]

  // Empty when unsure of any part. A list can be partial: it misses switches within one script and,
  // as above, other scripts.
  static func names(in text: String) -> [String] {
    codes(in: text).map { Locale(identifier: "en").localizedString(forIdentifier: $0) ?? $0 }
  }

  // The same languages as BCP 47 codes, which the model's locale support check takes.
  static func codes(in text: String) -> [String] {
    var wordsByScript: [Int: [Substring]] = [:]
    var order: [Int] = []
    for word in text.split(whereSeparator: { !$0.isLetter && $0 != "'" && $0 != "’" }) {
      guard let scalar = word.unicodeScalars.first(where: { $0.properties.isAlphabetic }),
        let script = scripts.firstIndex(where: { $0.contains(scalar.value) })
      else { continue }
      if wordsByScript[script] == nil { order.append(script) }
      wordsByScript[script, default: []].append(word)
    }

    let spoken = order.filter { wordsByScript[$0, default: []].count >= minimumWordsPerScript }
    let parts =
      spoken.count > 1 ? spoken.map { wordsByScript[$0, default: []].joined(separator: " ") } : [text]

    var codes: [String] = []
    for part in parts {
      guard let whole = code(of: part) else { return [] }
      if !codes.contains(whole) { codes.append(whole) }
      // The recognizer names only the dominant language of a part, so a sentence of another
      // language in the same script is looked at on its own.
      for sentence in sentences(of: part) {
        if let other = code(of: sentence), !codes.contains(other) { codes.append(other) }
      }
    }
    return codes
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

  private static func code(of text: String) -> String? {
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    guard let best = recognizer.languageHypotheses(withMaximum: 1).first,
      best.value >= minimumConfidence
    else { return nil }
    return best.key.rawValue
  }
}
