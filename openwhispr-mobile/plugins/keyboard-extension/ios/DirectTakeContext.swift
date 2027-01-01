import Foundation

/// Builds cookie-free take settings from the direct keyboard's captured configuration.
enum DirectTakeContext {
  enum ContextError: Error { case invalidTone }

  static func encode(config: DirectDictationConfig, tone: String, translationTarget: String?) throws -> Data {
    guard ["default", "formal", "casual", "very_casual", "excited", "raw"].contains(tone) else {
      throw ContextError.invalidTone
    }
    let provider: String
    let snapshotEngine: String
    let localModel: String?
    switch config.engine {
    case .cloud:
      provider = "cloud"
      snapshotEngine = "cloud"
      localModel = nil
    case let .local(model, _):
      provider = "local"
      snapshotEngine = "local"
      localModel = model.rawValue
    case .openAI:
      provider = "byok"
      snapshotEngine = "openai"
      localModel = nil
    }
    var snapshot: [String: Any] = [
      "version": 3,
      "enabled": true,
      "userId": config.userId,
      "engine": snapshotEngine,
      "appVersion": config.appVersion as Any? ?? NSNull(),
      "language": config.language as Any? ?? NSNull(),
      "cleanup": ["enabled": config.cleanup.enabled, "language": config.cleanup.language as Any? ?? NSNull(),
                  "toneApplies": config.cleanup.toneApplies, "customPrompt": config.cleanup.customPrompt as Any? ?? NSNull(),
                  "agentName": config.cleanup.agentName as Any? ?? NSNull()],
      "dictionary": ["personal": config.dictionary.personal, "shared": config.dictionary.shared, "prompt": config.dictionary.prompt],
      "snippets": config.snippets.map { ["trigger": $0.trigger, "replacement": $0.replacement] },
      "translation": ["enabled": config.translation.enabled, "prompt": config.translation.prompt],
      "speechPrompt": config.speechPrompt,
    ]
    switch config.engine {
    case let .cloud(url): snapshot["apiBaseUrl"] = url.absoluteString
    case let .local(model, languageHint):
      snapshot["local"] = ["model": model.rawValue, "languageHint": languageHint as Any? ?? NSNull()]
    case let .openAI(model, cleanup):
      var openAI: [String: Any] = ["model": model]
      if let cleanup {
        var cleanupDict: [String: Any] = [
          "model": cleanup.model,
          "prompt": cleanup.prompt,
          "tones": cleanup.tones,
        ]
        if let temperature = cleanup.temperature { cleanupDict["temperature"] = temperature }
        if let presetPrompt = cleanup.presetPrompt { cleanupDict["presetPrompt"] = presetPrompt }
        openAI["cleanup"] = cleanupDict
      }
      snapshot["openAI"] = openAI
    }
    let context: [String: Any] = [
      "version": 1,
      "source": "keyboard",
      "route": ["provider": provider],
      "tone": tone,
      "translationTarget": translationTarget as Any? ?? NSNull(),
      "language": config.language as Any? ?? NSNull(),
      "localModel": localModel as Any? ?? NSNull(),
      "cleanupEnabled": config.cleanup.enabled,
      "usageIdentity": ["userId": config.userId, "isAnonymous": false],
      "directConfig": snapshot,
    ]
    return try JSONSerialization.data(withJSONObject: context, options: [.sortedKeys])
  }

  static func decodeConfig(_ data: Data) -> DirectDictationConfig? {
    guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let snapshot = root["directConfig"] as? [String: Any],
          let encoded = try? JSONSerialization.data(withJSONObject: snapshot, options: [.sortedKeys]),
          let json = String(data: encoded, encoding: .utf8) else { return nil }
    return DirectDictationConfig.decode(json)
  }
}
