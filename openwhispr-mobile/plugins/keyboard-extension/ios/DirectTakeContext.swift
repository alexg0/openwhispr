import Foundation

/// Builds cookie-free take settings from the direct keyboard's captured configuration.
enum DirectTakeContext {
  enum ContextError: Error { case invalidTone }

  static func encode(config: DirectDictationConfig, tone: String, translationTarget: String?) throws -> Data {
    guard ["default", "formal", "casual", "very_casual", "excited", "raw"].contains(tone) else {
      throw ContextError.invalidTone
    }
    let provider: String
    let localModel: String?
    switch config.engine {
    case .cloud:
      provider = "cloud"
      localModel = nil
    case let .local(model, _):
      provider = "local"
      localModel = model.rawValue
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
    ]
    return try JSONSerialization.data(withJSONObject: context, options: [.sortedKeys])
  }
}
