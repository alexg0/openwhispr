import Foundation

/// Unit tests for Russian, added so fixes typed in Russian can reach the dictionary: the
/// ЙЦУКЕН rows with ё held on е and ъ on ь, a word list that files ё under е, autocorrect that
/// leaves ё out or in as it was typed, and the take watch's judge over the Russian word list.
extension TypingTests {
  static func runRussianTests(plugin: URL) {
    runRussianLayoutTests()
    let environment = BenchEnvironment(plugin: plugin, language: .russian, layout: .qwerty, split: "dev")
    runRussianAutocorrectTests(environment)
    runRussianTakeFixTests(environment)
  }

  private static func runRussianLayoutTests() {
    for layout in KeyLayoutKind.allCases {
      let rows = KeyRows.letters(language: .russian, layout: layout)
      check("ru: ЙЦУКЕН rows on the \(layout.rawValue) setting",
        rows.map { String($0) } == ["йцукенгшщзх", "фывапролджэ", "ячсмитьбю"])
    }
    let letters = KeyRows.russian.joined()
    check("ru: every letter but ё and ъ has a key, once",
      Set(letters).count == letters.count && Set(letters).union(["ё", "ъ"]) == Set("абвгдеёжзийклмнопрстуфхцчшщъыьэюя"))
    check("ru: holding е offers ё", KeyRows.accents(for: "е", hasDedicatedUmlauts: false, language: .russian) == ["ё"])
    check("ru: holding ь offers ъ", KeyRows.accents(for: "ь", hasDedicatedUmlauts: false, language: .russian) == ["ъ"])
    check("ru: a Russian device types Russian", TypingLanguage.preferred(from: ["ru-RU", "en-US"]) == .russian)
    check("ru: only Russian and Ukrainian draw rows of their own", TypingLanguage.allCases.filter { !$0.drawsLatinLayout } == [.russian, .ukrainian])
    check("ru: keys file ё under е", TypingLexicon.key(of: "Ещё", folding: true) == Array("еще".utf16)
      && TypingLexicon.key(of: "ЁЖ", folding: true) == Array("еж".utf16))
    check("ru: й keeps its own key, never folded to и", TypingLexicon.key(of: "мой", folding: true) == Array("мой".utf16)
      && TypingLexicon.key(of: "мои\u{0306}", folding: true) == Array("мой".utf16))
  }

  private static func runRussianAutocorrectTests(_ environment: BenchEnvironment) {
    let expect = checker(environment)
    // Slips on the ЙЦУКЕН rows.
    expect("спасиюо", "спасибо", "большое")
    expect("привте", "привет", "")
    expect("Привте", "Привет", "")
    expect("сегодян", "сегодня", "я приду")
    // ъ is held on ь, so ь is the usual slip for it.
    expect("обьявление", "объявление", "новое")
    // ё may be left out: a word typed with е stays as it was typed, even where ё is more likely.
    expect("еще", "еще", "я")
    expect("все", "все", "это")
    // A form the word list lacks, typed right, stays: every Russian word inflects.
    expect("допишешь", "допишешь", "когда")
    let corrector = environment.corrector()
    check("ru: ещё is offered for еще", corrector.correct("еще", previous: nil, sentenceStart: false).alternatives.contains("ещё"))
    let session = TypingSession(corrector: environment.corrector())
    session.policy = TypingFieldPolicy(autocorrects: true, suggests: false, learns: false)
    var document = BenchDocument()
    let sentence = "Я напишу тебе завтра утром, когда всё будет готово. "
    for character in sentence { document.apply(session.insert(String(character))) }
    check("ru: a correct sentence stays (got \"\(document.text)\")", document.text == sentence)
  }

  /// The judge as the keyboard builds it when a take watch ends: a word is common when the
  /// language's word list has it.
  private static func runRussianTakeFixTests(_ environment: BenchEnvironment) {
    let lexicon = environment.lexicon()
    let judge = TakeFixJudge(isCommon: { !lexicon.ids(forKey: lexicon.key(of: $0)).isEmpty })
    let raw = "напомни про кубер нетис в пятницу"
    let cleaned = "Напомни про кубер нетис в пятницу."
    check("ru: a fixed word the word list lacks is added",
      judge.fixes(raw: raw, cleaned: cleaned, edited: "Напомни про Кубернетис в пятницу.")
        == [TakeFixJudge.Fix(word: "Кубернетис", reason: "speech")])
    check("ru: a misheard common word fixed is not",
      judge.fixes(raw: "он сказал отчёт вчера", cleaned: "Он сказал отчёт вчера.", edited: "Он показал отчёт вчера.").isEmpty)
    check("ru: ё put in a word that has it is not",
      judge.fixes(raw: "это еще не всё", cleaned: "Это еще не всё.", edited: "Это ещё не всё.").isEmpty)
  }
}
