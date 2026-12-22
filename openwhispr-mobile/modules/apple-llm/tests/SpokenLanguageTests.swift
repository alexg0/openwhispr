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
    expect("ok", [])
    expect("", [])
    if failures > 0 { exit(1) }
    print("spoken language tests passed")
  }
}
