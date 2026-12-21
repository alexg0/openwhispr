import Foundation

// Intent (OPEN-22): the keyboard judges a user's fixes to a dictated take from its raw, cleaned
// and edited text, and only a fix that is probably a word worth keeping becomes a candidate.
@main
struct TakeFixTests {
  static var failures = 0

  static func expect(_ condition: Bool, _ message: String, line: Int = #line) {
    if !condition {
      failures += 1
      print("FAIL line \(line): \(message)")
    }
  }

  static let common: Set<String> = [
    "check", "the", "dashboard", "friday", "monday", "meeting", "apply", "file", "see", "you",
    "on", "now", "send", "report", "to", "team", "tomorrow", "please", "move", "lunch", "cube",
    "control", "graph", "what", "time", "is",
  ]
  static let judge = TakeFixJudge(isCommon: { common.contains($0.lowercased()) })

  static func main() throws {
    judgeTests()
    watchTests()
    try storeTests()
    if failures > 0 {
      print("\(failures) failure(s)")
      exit(1)
    }
    print("take fix tests passed")
  }

  // MARK: Judge

  static func judgeTests() {
    let speech = judge.fixes(
      raw: "check the graph ana dashboard", cleaned: "Check the graph ana dashboard.",
      edited: "Check the Grafana dashboard.")
    expect(speech == [.init(word: "Grafana", reason: "speech")], "speech fix: \(speech)")

    let cleanup = judge.fixes(
      raw: "kubectl apply the file", cleaned: "Cube CTL apply the file.",
      edited: "kubectl apply the file.")
    expect(cleanup == [.init(word: "kubectl", reason: "cleanup")], "cleanup fix: \(cleanup)")

    let swapped = judge.fixes(
      raw: "see you on friday", cleaned: "See you on Friday.", edited: "See you on Monday.")
    expect(swapped.isEmpty, "a common word swapped is not a name: \(swapped)")

    let rewrite = judge.fixes(
      raw: "send the report to the team tomorrow please",
      cleaned: "Send the report to the team tomorrow, please.",
      edited: "Could you email Dana the quarterly numbers instead?")
    expect(rewrite.isEmpty, "a rewrite is not a spelling fix: \(rewrite)")

    expect(
      judge.fixes(raw: "see you friday", cleaned: "See you Friday.", edited: "See you Friday.").isEmpty,
      "an untouched take has no fixes")

    let casing = judge.fixes(
      raw: "move the lunch", cleaned: "Move the Lunch.", edited: "Move the lunch.")
    expect(casing.isEmpty, "a case-only change is skipped: \(casing)")

    let inner = judge.fixes(
      raw: "i use github daily", cleaned: "I use github daily.", edited: "I use GitHub daily.")
    expect(inner == [.init(word: "GitHub", reason: "cleanup")], "a new inner capital is kept: \(inner)")

    let address = judge.fixes(
      raw: "mail dana", cleaned: "Mail dana.", edited: "Mail dana@example.com.")
    expect(address.isEmpty, "an email address is never a word: \(address)")

    let known = TakeFixJudge(isCommon: { common.contains($0.lowercased()) }, isKnown: { $0 == "Grafana" })
    expect(
      known.fixes(raw: "check the graph ana dashboard", cleaned: "Check the graph ana dashboard.",
        edited: "Check the Grafana dashboard.").isEmpty,
      "a word the dictionary has is not added again")

    let many = judge.fixes(
      raw: "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron",
      cleaned: "alpha bex gamma dolta epsilon zita eta thita iota kapa lambda mu nu xi omicron",
      edited: "alpha Beta gamma Delta epsilon Zeta eta Theta iota Kappa lambda mu nu xi omicron")
    expect(many.count == TakeFixJudge.maxFixesPerTake, "at most three fixes per take: \(many.count)")
  }

  // MARK: Watch

  static let anchorText = "Notes for the call. "
  static let afterText = " Thanks again for your time today."

  static func newWatch(take: String = "Check the graph ana dashboard.", at now: TimeInterval = 0) -> TakeWatch? {
    TakeWatch(
      documentID: doc, cleaned: take, raw: "check the graph ana dashboard",
      contextBefore: anchorText + take, contextAfter: afterText, now: now)
  }
  static let doc = UUID()

  static func watchTests() {
    guard var watch = newWatch() else { return expect(false, "a take shown whole starts a watch") }

    expect(watch.edited == nil, "an unchanged take has no edit")

    // Caret in the middle of "Grafana" while it is being typed: not a finished word.
    var state = watch.observe(
      documentID: doc, before: anchorText + "Check the Graf", after: "ana dashboard." + afterText,
      stable: true, now: 1)
    expect(state == .following, "mid-edit keeps following")
    expect(watch.edited == nil, "a caret inside a word is not read")

    state = watch.observe(
      documentID: doc, before: anchorText + "Check the Grafana", after: " dashboard." + afterText,
      stable: true, now: 2)
    expect(state == .following, "a finished edit keeps following")
    expect(watch.edited == "Check the Grafana dashboard.", "the edit is read between the anchors: \(String(describing: watch.edited))")

    state = watch.observe(documentID: UUID(), before: "x", after: "", stable: true, now: 3)
    expect(state == .ended, "another field ends the watch")

    guard var gone = newWatch() else { return expect(false, "watch for lost anchors") }
    expect(
      gone.observe(documentID: doc, before: "Something else entirely", after: "", stable: true, now: 4) == .ended,
      "lost anchors end the watch")

    guard var late = newWatch() else { return expect(false, "watch for lifetime") }
    expect(
      late.observe(documentID: doc, before: anchorText + "Check the graph ana dashboard.", after: afterText,
        stable: true, now: TakeWatch.lifetime + 1) == .ended,
      "a watch ends after its lifetime")

    // A Raw swap replaces the take on purpose; that is not a fix.
    guard var swap = newWatch() else { return expect(false, "watch for raw swap") }
    swap.restart(with: "check the graph ana dashboard")
    _ = swap.observe(
      documentID: doc, before: anchorText + "check the graph ana dashboard", after: afterText,
      stable: true, now: 5)
    expect(swap.edited == nil, "a Raw swap is not an edit")

    // The text must read back from the field exactly once.
    expect(
      TakeWatch(documentID: doc, cleaned: "ok ok", raw: "ok ok", contextBefore: "ok ok", contextAfter: " then more",
        now: 0) != nil,
      "empty before-anchor reads as start of field")
    expect(
      TakeWatch(documentID: nil, cleaned: "x y z", raw: "x y z", contextBefore: "x y z", contextAfter: "", now: 0) == nil,
      "no document id, no watch")
    expect(
      TakeWatch(documentID: doc, cleaned: "x y z", raw: "x y z", contextBefore: "other", contextAfter: "", now: 0) == nil,
      "a take not at the caret, no watch")

    // A field longer than the region cap is never read.
    let long = String(repeating: "word ", count: 1200)
    expect(
      TakeWatch.region(before: "a " + long, after: " z", anchorBefore: "a ", anchorAfter: " z") == nil,
      "a very long region is refused")
  }

  // MARK: Store

  static func storeTests() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = DictionaryCandidateStore.url(in: dir)

    expect(DictionaryCandidateStore.drain(at: url)?.isEmpty == true, "nothing to drain at first")
    let a = DictionaryCandidate(word: "Grafana", reason: "speech", language: "en", at: 1, account: "u1")
    let b = DictionaryCandidate(word: "grafana", reason: "speech", language: "en", at: 2, account: "u1")
    let c = DictionaryCandidate(word: "kubectl", reason: "cleanup", language: "en", at: 3, account: nil)
    expect(DictionaryCandidateStore.append([a, b, c], to: url), "append succeeds")
    let drained = DictionaryCandidateStore.drain(at: url) ?? []
    expect(drained.map(\.word) == ["Grafana", "kubectl"], "a repeat of a word is kept once: \(drained.map(\.word))")
    expect(DictionaryCandidateStore.drain(at: url)?.isEmpty == true, "draining empties the file")

    let many = (0..<(DictionaryCandidateStore.limit + 50)).map {
      DictionaryCandidate(word: "word\($0)", reason: "speech", language: "en", at: Int64($0), account: nil)
    }
    DictionaryCandidateStore.append(many, to: url)
    expect((DictionaryCandidateStore.drain(at: url) ?? []).count == DictionaryCandidateStore.limit,
      "the file is capped")
  }
}
