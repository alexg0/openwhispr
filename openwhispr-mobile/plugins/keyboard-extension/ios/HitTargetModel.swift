import Foundation

/// The knobs of `HitTargetModel`, tuned on the dev sentences (see tests/typing/TargetsBench.swift).
struct HitTargetParameters {
  /// Spread of a tap around the key it was meant for, as a fraction of the key pitch.
  var sigma = 0.21
  /// Share of the next-letter prior given to every letter equally, so none is impossible.
  var floor = 0.05
  /// Frequency mass standing for words the lexicon doesn't have. A prefix with few known
  /// continuations is probably one of those, so its prior flattens toward equal shares.
  var unknownMass = 1e-6
  /// The most a prior may favour one letter over another, in nats. Bounds how far a
  /// boundary moves whatever the lexicon says.
  var cap = 5.0
  /// The centred share of a key, in each direction, where a tap always types that key.
  var innerShare = 0.6

  mutating func set(_ name: String, _ value: Double) {
    switch name {
    case "sigma": sigma = value
    case "floor": floor = value
    case "unknownMass": unknownMass = value
    case "cap": cap = value
    default: fatalError("Unknown parameter \(name)")
    }
  }
}

/// Dynamic hit targets: the keys look the same, but the touch boundary between neighbouring
/// letter keys leans toward the letter the language expects next, as on the iOS keyboard.
/// A tap well inside a key always types that key.
final class HitTargetModel {
  let lexicon: TypingLexicon
  let geometry: KeyGeometry
  var parameters = HitTargetParameters()

  /// The letter keys in a fixed order, so equal scores resolve the same way every time.
  private let codes: [UInt16]
  private let xs: [Double]
  private let ys: [Double]
  private let hasApostropheKey: Bool
  private static let apostrophe: UInt8 = 0x27
  /// Ukrainian's apostrophe key, which types ʼ inside a word before я, ю, є or ї ("мʼясо").
  private let hasInWordApostropheKey: Bool
  private static let inWordApostrophe: UInt16 = 0x2BC
  private static let inWordApostropheFollowers = Array("яюєї".utf16)
  /// Trie node → the share of its words' frequency written with ʼ before the node's letter.
  private var inWordApostropheShares: [Int: Double] = [:]

  init(lexicon: TypingLexicon, geometry: KeyGeometry) {
    self.lexicon = lexicon
    self.geometry = geometry
    let keys = geometry.centresByCode.sorted { $0.key < $1.key }
    codes = keys.map(\.key)
    xs = keys.map { Double($0.value.x) }
    ys = keys.map { Double($0.value.y) }
    hasApostropheKey = geometry.centresByCode[UInt16(HitTargetModel.apostrophe)] != nil
    hasInWordApostropheKey = geometry.centresByCode[HitTargetModel.inWordApostrophe] != nil
  }

  /// The key whose centre is nearest: what a keyboard without this model types.
  func fixedLetter(at point: CGPoint) -> UInt16? {
    nearestIndex(Double(point.x), Double(point.y)).map { codes[$0] }
  }

  /// The letter key a tap means.
  ///
  /// - prefix: the key (`lexicon.key(of:)`) of the word typed so far; empty at
  ///   the start of a word; nil when there is no word to go on (right after a digit or a
  ///   symbol), which gives the fixed targets.
  /// - previousID: the lexicon id of the word before, `TypingLexicon.sentenceStart` at the
  ///   start of a sentence, nil when unknown.
  /// - afterApostrophe: the word typed so far ends in an apostrophe, which its key leaves out.
  func letter(at point: CGPoint, prefix: [UInt16]?, previousID: Int?, afterApostrophe: Bool = false) -> UInt16? {
    let x = Double(point.x), y = Double(point.y)
    guard let nearest = nearestIndex(x, y) else { return nil }
    let halfWidth = Double(geometry.keySize.width) * parameters.innerShare / 2
    let halfHeight = Double(geometry.keySize.height) * parameters.innerShare / 2
    // The guarantee: nothing the lexicon says reaches into the middle of a key. Inner
    // rects of different keys can't overlap, so the nearest key is the only one to check.
    if abs(x - xs[nearest]) <= halfWidth, abs(y - ys[nearest]) <= halfHeight { return codes[nearest] }
    guard let prefix else { return codes[nearest] }
    let prefixNodes = lexicon.foldsAccents
      ? lexicon.node(forKey: prefix).map { [$0] } ?? [] : lexicon.nodes(forKey: prefix, held: geometry.heldLetters)
    guard !prefixNodes.isEmpty else { return codes[nearest] }

    // Only letters typed next count: the words that end here are a tap on space instead.
    var continuing = 0.0
    for node in prefixNodes {
      let range = lexicon.terminals(of: node).upperBound..<lexicon.words(under: node).upperBound
      continuing += lexicon.probability(ofWordsIn: range, after: previousID)
    }
    // French AZERTY has an apostrophe key among the letters: what it types next are the
    // elisions that end here ("l" → "l'").
    var elided = 0.0
    if hasApostropheKey {
      for id in prefixNodes.flatMap(lexicon.terminals(of:)) where lexicon.utf8(id).last == HitTargetModel.apostrophe {
        elided += lexicon.probability(ofWordsIn: id..<(id + 1), after: previousID)
      }
    }
    // Pinyin runs its words together: after a reading that is a word, the next letter may
    // just as well start the next word.
    var ended = 0.0
    if lexicon.readingKeys {
      for node in prefixNodes {
        ended += lexicon.probability(ofWordsIn: lexicon.terminals(of: node), after: previousID)
      }
    }
    // Ukrainian writes ʼ inside a word, before я, ю, є or ї, and keys leave it out: of the words
    // under one of those letters, the ones written with ʼ before it ("м" → "мʼясо") are a tap
    // on the apostrophe key next, and right after a typed ʼ they are the only words left.
    var written: [UInt16: Double] = [:]
    if hasInWordApostropheKey, !prefix.isEmpty {
      for node in prefixNodes {
        for follower in HitTargetModel.inWordApostropheFollowers {
          guard let child = lexicon.child(of: node, character: follower) else { continue }
          let share = inWordApostropheShare(of: child, depth: prefix.count)
          guard share > 0 else { continue }
          written[follower, default: 0] += share * lexicon.probability(ofWordsIn: lexicon.words(under: child), after: previousID)
        }
      }
    }
    let apostropheMass = written.values.reduce(0, +)
    let afterApostrophe = afterApostrophe && hasInWordApostropheKey
    if afterApostrophe { continuing = apostropheMass }
    let total = continuing + elided + ended + parameters.unknownMass
    guard total > 0 else { return codes[nearest] }

    let sigma = parameters.sigma * Double(geometry.pitch)
    let spatial = 1 / (2 * sigma * sigma)
    // A key further than this can't win even with the whole cap in its favour.
    let nearestSquared = squaredDistance(nearest, x, y)
    let reach = nearestSquared + parameters.cap / spatial
    let equalShare = 1 / Double(codes.count)
    let lowest = -parameters.cap
    var best = nearest
    var bestScore = -Double.infinity
    for index in codes.indices {
      let squared = squaredDistance(index, x, y)
      guard squared <= reach else { continue }
      var mass = codes[index] == UInt16(HitTargetModel.apostrophe) ? elided : 0.0
      if afterApostrophe {
        mass = written[codes[index]] ?? 0
      } else if codes[index] == HitTargetModel.inWordApostrophe {
        mass = apostropheMass
      } else {
        let held = geometry.heldLetters[codes[index]]
        for node in prefixNodes {
          lexicon.forEachChild(of: node, typing: codes[index], doubleS: lexicon.writesDoubleS) { child in
            mass += lexicon.probability(ofWordsIn: lexicon.words(under: child), after: previousID)
          }
          // A letter held on this key is typed here too; Swiss ß, typed ss, was counted above.
          if let held, !lexicon.writesDoubleS || held != 0xDF, let child = lexicon.child(of: node, character: held) {
            mass += lexicon.probability(ofWordsIn: lexicon.words(under: child), after: previousID)
          }
        }
        mass = max(0, mass - (written[codes[index]] ?? 0))
      }
      if ended > 0, let child = lexicon.child(of: TypingLexicon.root, character: codes[index]) {
        mass += ended * lexicon.mass(lexicon.words(under: child))
      }
      let known = (mass + parameters.unknownMass * equalShare) / total
      let prior = (1 - parameters.floor) * known + parameters.floor * equalShare
      let score = max(log(prior), lowest) - squared * spatial
      if score > bestScore {
        bestScore = score
        best = index
      }
    }
    // The other half of the guarantee: the winner's own middle is the only one a tap may
    // be in, and that was handled above, so a tap in another key's middle never gets here.
    return codes[best]
  }

  /// The share of the frequency of the words under `node`, a letter `depth` letters into the
  /// word, that are written with ʼ right before that letter. From the words' own frequency,
  /// not the word before, so it can be kept: the first tap after a prefix reads every word
  /// under the node once.
  private func inWordApostropheShare(of node: Int, depth: Int) -> Double {
    if let share = inWordApostropheShares[node] { return share }
    let range = lexicon.words(under: node)
    var written = 0.0
    for id in range where Self.hasInWordApostrophe(lexicon.utf8(id), after: depth) {
      written += lexicon.mass(id..<(id + 1))
    }
    let all = lexicon.mass(range)
    let share = all > 0 ? min(1, written / all) : 0
    if inWordApostropheShares.count >= 4096 { inWordApostropheShares.removeAll(keepingCapacity: true) }
    inWordApostropheShares[node] = share
    return share
  }

  /// Whether a word's UTF-8 has ʼ (CA BC) right after its first `letters` letters.
  private static func hasInWordApostrophe(_ bytes: UnsafeBufferPointer<UInt8>, after letters: Int) -> Bool {
    var seen = 0
    var index = 0
    while index < bytes.count {
      let lead = bytes[index]
      let length = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4
      let isApostrophe = lead == 0xCA && index + 1 < bytes.count && bytes[index + 1] == 0xBC
      if seen == letters { return isApostrophe }
      if !isApostrophe { seen += 1 }
      index += length
    }
    return false
  }

  @inline(__always) private func squaredDistance(_ index: Int, _ x: Double, _ y: Double) -> Double {
    let dx = x - xs[index], dy = y - ys[index]
    return dx * dx + dy * dy
  }

  private func nearestIndex(_ x: Double, _ y: Double) -> Int? {
    var best: Int?
    var bestSquared = Double.infinity
    for index in codes.indices {
      let squared = squaredDistance(index, x, y)
      if squared < bestSquared {
        bestSquared = squared
        best = index
      }
    }
    return best
  }
}
