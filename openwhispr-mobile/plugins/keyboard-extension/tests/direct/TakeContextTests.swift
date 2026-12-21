import Foundation

extension DirectDictationTests {
  static func testTakeContext() {
    do {
      let cloud = DirectDictationConfig.decode(validConfig)!
      let data = try DirectTakeContext.encode(config: cloud, tone: "raw", translationTarget: "es")
      guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let route = result["route"] as? [String: Any],
            let identity = result["usageIdentity"] as? [String: Any] else {
        expect(false, true, "direct context contains a route and identity")
        return
      }
      expect(result["version"] as? Int, 1, "direct context version")
      expect(result["source"] as? String, "keyboard", "direct context source")
      expect(route["provider"] as? String, "cloud", "direct context cloud route")
      expect(result["tone"] as? String, "raw", "direct context raw tone")
      expect(result["translationTarget"] as? String, "es", "direct context translation")
      expect(result["language"] as? String, "en", "direct context language")
      expect(result["localModel"] is NSNull, true, "direct cloud has no local model")
      expect(result["cleanupEnabled"] as? Bool, true, "direct context cleanup")
      expect(identity["userId"] as? String, "u1", "direct context account")
      expect(identity["isAnonymous"] as? Bool, false, "direct context account kind")
      expect(result["cookie"] == nil, true, "direct context excludes credentials")
      expect(DirectTakeContext.decodeConfig(data), cloud, "direct context restores captured Cloud settings")
      let local = DirectDictationConfig.decode(localConfig)!
      let localData = try DirectTakeContext.encode(config: local, tone: "default", translationTarget: nil)
      guard let localResult = try JSONSerialization.jsonObject(with: localData) as? [String: Any],
            let localRoute = localResult["route"] as? [String: Any] else {
        expect(false, true, "direct local context contains its route")
        return
      }
      expect(localRoute["provider"] as? String, "local", "direct context local route")
      expect(localResult["localModel"] as? String, "parakeet-v3", "direct context model")
      expect(localResult["cleanupEnabled"] as? Bool, false, "direct local cleanup remains off")
      expect(localResult["translationTarget"] is NSNull, true, "direct local has no translation")
      expect(DirectTakeContext.decodeConfig(localData), local, "direct context restores captured local settings")
      do {
        _ = try DirectTakeContext.encode(config: cloud, tone: "unknown", translationTarget: nil)
        expect(false, true, "unknown direct tone refused")
      } catch DirectTakeContext.ContextError.invalidTone {}
    } catch {
      expect(false, true, "direct context encodes: \(error)")
    }
  }
}
