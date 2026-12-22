import Foundation

/// Unit tests for Ukrainian, added so fixes typed in Ukrainian can reach the dictionary: the
/// ЙЦУКЕН rows with ї, є, ґ and the apostrophe ʼ on keys of their own, a word list that writes
/// ʼ and files words without it, autocorrect and tap targets that know where ʼ goes, and the
/// take watch's judge over the Ukrainian word list.
extension TypingTests {
  static func runUkrainianTests(plugin: URL) {
    runUkrainianLayoutTests()
    let environment = BenchEnvironment(plugin: plugin, language: .ukrainian, layout: .qwerty, split: "dev")
    runUkrainianAutocorrectTests(environment)
    runUkrainianTapTargetTests(environment)
    runUkrainianTakeFixTests(environment)
  }

  private static func runUkrainianLayoutTests() {
    for layout in KeyLayoutKind.allCases {
      let rows = KeyRows.letters(language: .ukrainian, layout: layout)
      check("uk: ЙЦУКЕН rows on the \(layout.rawValue) setting",
        rows.map { String($0) } == ["йцукенгшщзхї", "фівапролджєʼ", "ячсмитьбюґ"])
    }
    let keys = KeyRows.ukrainian.joined()
    let letters = keys.filter { $0 != KeyRows.ukrainianApostrophe }
    check("uk: every letter has a key, once",
      Set(keys).count == keys.count && Set(letters) == Set("абвгґдеєжзиіїйклмнопрстуфхцчшщьюя"))
    check("uk: the apostrophe key types ʼ (U+02BC)", KeyRows.ukrainianApostrophe.unicodeScalars.map(\.value) == [0x2BC])
    check("uk: holding ʼ offers the other apostrophes",
      KeyRows.accents(for: KeyRows.ukrainianApostrophe, hasDedicatedUmlauts: false, language: .ukrainian)
        == ["'", "\u{2019}", "\u{2018}", "`"])
    check("uk: no letter holds another",
      letters.allSatisfy { KeyRows.accents(for: $0, hasDedicatedUmlauts: false, language: .ukrainian).isEmpty })
    check("uk: a Ukrainian device types Ukrainian", TypingLanguage.preferred(from: ["uk-UA", "en-US"]) == .ukrainian)
    check("uk: Ukrainian draws its own rows", !TypingLanguage.ukrainian.drawsLatinLayout)
    check("uk: keys leave every apostrophe out",
      ["мʼясо", "м'ясо", "м\u{2019}ясо", "Мʼясо"].allSatisfy { TypingLexicon.key(of: $0) == Array("мясо".utf16) })
    check("uk: a typed ' or ’ is the word list's ʼ",
      TypingLanguage.ukrainian.withLexiconApostrophes("м'ясо") == "мʼясо"
        && TypingLanguage.ukrainian.withLexiconApostrophes("пам\u{2019}ять") == "памʼять")
    check("uk: other languages keep the straight apostrophe",
      TypingLanguage.french.withLexiconApostrophes("aujourd\u{2019}hui") == "aujourd'hui"
        && !TypingLanguage.russian.isApostrophe(KeyRows.ukrainianApostrophe))
    check("uk: quotes are «»", TypingLanguage.ukrainian.quotes == ("\u{00AB}", "\u{00BB}"))
  }

  private static func runUkrainianAutocorrectTests(_ environment: BenchEnvironment) {
    let expect = checker(environment)
    // Slips on the ЙЦУКЕН rows.
    expect("дякуб", "дякую", "")
    expect("сьогрдні", "сьогодні", "я прийду")
    expect("Привіь", "Привіт", "")
    // и for і, which Russian writes alike.
    expect("мисто", "місто", "велике")
    // ʼ left out is put in; ' or ’, held for on the apostrophe key, are kept as typed.
    expect("мясо", "мʼясо", "свіже")
    expect("мʼясо", "мʼясо", "свіже")
    expect("Мʼясо", "Мʼясо", "")
    expect("мʼчсо", "мʼясо", "свіже")
    expect("Мʼчсо", "Мʼясо", "")
    expect("м'ясо", "м'ясо", "свіже")
    expect("пам’ять", "пам’ять", "добра")
    // ʼ anywhere but before я, ю, є or ї is a slip off є or ї, the keys beside and above it;
    // the word before says which.
    expect("моʼ", "моє", "це")
    expect("моʼ", "мої", "всі")
    expect("Своʼ", "Свої", "")
    expect("їʼ", "її", "я бачив")
    // A form the word list lacks, typed right, stays: every Ukrainian word inflects.
    expect("допишеш", "допишеш", "коли")
    let session = TypingSession(corrector: environment.corrector())
    session.policy = TypingFieldPolicy(autocorrects: true, suggests: false, learns: false)
    for sentence in [
      "Я напишу тобі завтра вранці, коли все буде готово. ",
      "Моя сімʼя любить мʼясо і памʼятає про обʼєднання. ",
    ] {
      var document = BenchDocument()
      for character in sentence { document.apply(session.insert(String(character))) }
      check("uk: a correct sentence stays (got \"\(document.text)\")", document.text == sentence)
    }
  }

  /// Tap targets: after "м" the apostrophe key takes in the words written "мʼя…", and right
  /// after ʼ only я, ю, є and ї continue a word.
  private static func runUkrainianTapTargetTests(_ environment: BenchEnvironment) {
    let lexicon = environment.lexicon()
    let geometry = environment.geometry()
    let model = HitTargetModel(lexicon: lexicon, geometry: geometry)
    let apostrophe = UInt16(0x2BC)
    let ye = TypingLexicon.key(of: "є")[0]
    guard let apostropheCentre = geometry.centresByCode[apostrophe], let yeCentre = geometry.centresByCode[ye] else {
      check("uk: є and ʼ have keys", false)
      return
    }
    // Two points from the middle of two keys of a row, toward the first.
    let nearer = { (key: CGPoint, other: CGPoint) in
      CGPoint(x: (key.x + other.x) / 2 + (key.x < other.x ? -2 : 2), y: key.y)
    }
    let towardYe = nearer(yeCentre, apostropheCentre)
    let towardApostrophe = nearer(apostropheCentre, yeCentre)
    check("uk: fixed targets type the nearer key, є", model.fixedLetter(at: towardYe) == ye)
    check("uk: fixed targets type the nearer key, ʼ", model.fixedLetter(at: towardApostrophe) == apostrophe)
    check("uk: after \"пам\" the boundary leans toward ʼ (\"памʼять\")",
      model.letter(at: towardYe, prefix: TypingLexicon.key(of: "пам"), previousID: nil) == apostrophe)
    check("uk: after \"сво\" the boundary leans toward є (\"своє\")",
      model.letter(at: towardApostrophe, prefix: TypingLexicon.key(of: "сво"), previousID: nil) == ye)
    // Right after ʼ only я, ю, є and ї continue a word, so a tap nearer ч than я types я.
    let ya = TypingLexicon.key(of: "я")[0], che = TypingLexicon.key(of: "ч")[0]
    if let yaCentre = geometry.centresByCode[ya], let cheCentre = geometry.centresByCode[che] {
      let towardChe = nearer(cheCentre, yaCentre)
      check("uk: between я and ч, nearer ч, a plain tap after \"пам\" types ч",
        model.letter(at: towardChe, prefix: TypingLexicon.key(of: "пам"), previousID: nil) == che)
      check("uk: the same tap after \"памʼ\" types я",
        model.letter(at: towardChe, prefix: TypingLexicon.key(of: "пам"), previousID: nil, afterApostrophe: true) == ya)
    } else {
      check("uk: я and ч have keys", false)
    }
    // The inner 60% of a key still types it, right after ʼ too.
    let halfWidth = Double(geometry.keySize.width) * 0.3, halfHeight = Double(geometry.keySize.height) * 0.3
    var stolen = 0
    for (code, centre) in geometry.centresByCode {
      for column in -6...6 {
        for row in -6...6 {
          let point = CGPoint(
            x: Double(centre.x) + halfWidth * 0.999 * Double(column) / 6,
            y: Double(centre.y) + halfHeight * 0.999 * Double(row) / 6
          )
          for prefix in ["м", "пам", "обʼ", "з"] where model.letter(
            at: point, prefix: TypingLexicon.key(of: prefix), previousID: nil, afterApostrophe: true
          ) != code {
            stolen += 1
          }
        }
      }
    }
    check("uk: a tap in the inner 60% of a key types that key after ʼ", stolen == 0)
  }

  /// The judge as the keyboard builds it when a take watch ends: a word is common when the
  /// language's word list has it.
  private static func runUkrainianTakeFixTests(_ environment: BenchEnvironment) {
    let lexicon = environment.lexicon()
    let judge = TakeFixJudge(isCommon: { !lexicon.ids(forKey: lexicon.key(of: $0)).isEmpty })
    check("uk: a fixed word the word list lacks is added",
      judge.fixes(raw: "нагадай про кубер нетіс у пʼятницю", cleaned: "Нагадай про кубер нетіс у пʼятницю.",
        edited: "Нагадай про Кубернетіс у пʼятницю.")
        == [TakeFixJudge.Fix(word: "Кубернетіс", reason: "speech")])
    check("uk: a word with ʼ is added whole",
      judge.fixes(raw: "передай привіт соловйовенку", cleaned: "Передай привіт Соловйовенку.",
        edited: "Передай привіт Соловʼяненку.")
        == [TakeFixJudge.Fix(word: "Соловʼяненку", reason: "speech")])
    check("uk: a misheard common word fixed is not",
      judge.fixes(raw: "він сказав звіт учора", cleaned: "Він сказав звіт учора.", edited: "Він показав звіт учора.").isEmpty)
    check("uk: ʼ put in a word that has it is not",
      judge.fixes(raw: "до пятниці", cleaned: "До пятниці.", edited: "До пʼятниці.").isEmpty)
  }
}
