// Intent (user): offline cleanup keeps the source language. These pin that the language the cleanup
// instructions name is the one dictated, and that doubtful speech names none.
import Foundation

@main
struct SpokenLanguageTests {
  static var failures = 0

  static func expect(_ text: String, _ names: [String]) {
    let actual = SpokenLanguage.names(in: text)
    if actual != names {
      failures += 1
      print("FAIL \(text) -> \(actual), expected \(names)")
    }
  }

  static func main() {
    expect("ähm also ich wollte sagen dass das Meeting auf Freitag um drei ist", ["German"])
    expect("ну короче я хотел сказать что встреча переносится на пятницу в три часа", ["Russian"])
    expect(
      "so the deployment is done and everything looks fine но нам ещё нужно проверить логи на сервере",
      ["English", "Russian"])
    // One borrowed term in another script is not mixed speech.
    expect("мы обсудили это вчера и решили обновить Kubernetes на следующей неделе", ["Russian"])
    // Two languages in one script: the recognizer alone names only the dominant one (Spanish here).
    expect(
      "I will be at the office tomorrow morning with everyone from the team. Mañana por la tarde voy a estar en la oficina con todos los compañeros del equipo.",
      ["Spanish", "English"])
    // Another script's words no longer leave the rest of the text unnamed: Japanese beside English.
    expect(
      "so the release is ready and everything looks fine 明日の会議は午後三時に変更になりました",
      ["English", "Japanese"])
    expect("всё готово и мы можем начинать работу 我们明天下午三点开会讨论这个问题", ["Russian", "Chinese, Simplified"])
    // Punctuation survives the slicing, so a second sentence in the same script is still found.
    expect(
      "Я думаю, что всё готово. Но нам нужно ещё проверить логи на сервере. so the deployment is done and everything looks fine.",
      ["Russian", "English"])
    // A switch inside one sentence, with no punctuation around it, is named too.
    expect(
      "we should probably leave early because mañana por la tarde vamos a ir al cine con todos los amigos del equipo",
      ["Spanish", "English"])
    expect(
      "wir sollten morgen früh anfangen und dann gleich zusammen nach Hause gehen because the manager said we could leave early today",
      ["German", "English"])
    // A borrowed phrase inside a sentence is not a second language.
    expect("we ate at the little cafe near the station and ordered a la carte which was nice", ["English"])
    // Intent (OPEN-72): a script the check can't tell apart is never skipped. Cherokee words beside
    // English leave the text unnamed, so the keyboard falls back to its raw text.
    expect("we should finish the quarterly report before the end of the week ᏣᎳᎩ ᎦᏬᏂᎯᏍᏗ ᎤᎾᏙᏓᏆᏍᎬ", [])
    // Vietnamese letters sit in Latin Extended Additional and are still named.
    expect("chúng ta cần hoàn thành báo cáo hàng quý trước cuối tuần này để gửi cho giám đốc", ["Vietnamese"])
    // Tamil, Telugu and Ethiopic text is named rather than skipped.
    expect("நாங்கள் இந்த வாரம் முடிவதற்குள் காலாண்டு அறிக்கையை முடிக்க வேண்டும்", ["Tamil"])
    expect("ok", [])
    expect("", [])
    // Intent (OPEN-72): the script check the keyboard runs tells Hiragana, Katakana and Han apart
    // and skips the prolonged sound mark, as the app's check does.
    func checkScripts(_ ok: Bool, _ label: String) {
      if !ok { failures += 1; print("FAIL \(label)") }
    }
    checkScripts(SpokenLanguage.scripts(in: "ひらがな").count == 1, "hiragana is one script")
    checkScripts(SpokenLanguage.scripts(in: "カタカナ").count == 1, "katakana is one script")
    checkScripts(SpokenLanguage.scripts(in: "漢字").count == 1, "han is one script")
    checkScripts(SpokenLanguage.scripts(in: "ひらがなカタカナ漢字").count == 3, "the three stay apart")
    checkScripts(SpokenLanguage.scripts(in: "ー").isEmpty, "the prolonged sound mark names no script")
    checkScripts(SpokenLanguage.scripts(in: "ｺﾝﾋﾟｭｰﾀｰ") == SpokenLanguage.scripts(in: "コンピュータ"), "halfwidth kana are Katakana")
    checkScripts(SpokenLanguage.scripts(in: "ﾞﾟｰ").isEmpty, "the halfwidth marks name no script")
    if failures > 0 { exit(1) }
    print("spoken language tests passed")
  }
}
