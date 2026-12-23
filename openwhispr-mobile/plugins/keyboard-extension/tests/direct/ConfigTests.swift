import Foundation

extension DirectDictationTests {
  static let validConfig = """
    {"version":3,"enabled":true,"disabledReason":null,"engine":"cloud","local":null,"userId":"u1",
     "apiBaseUrl":"https://api.openwhispr.com","appVersion":"1.2.6","language":"en",
     "cleanup":{"enabled":true,"language":"en","toneApplies":true,"customPrompt":null,"agentName":null},
     "dictionary":{"personal":["Kubernetes"],"shared":["Gizmo"],"prompt":"Kubernetes, Gizmo"},
     "snippets":[{"trigger":"my email","replacement":"a@b.co"}],"futureField":1}
    """

  /// The contract's Local example, as `src/lib/keyboardDirectSync.ts` writes it.
  static let localConfig = """
    {"version":3,"enabled":true,"disabledReason":null,"engine":"local",
     "local":{"model":"parakeet-v3","languageHint":"de"},"userId":"u1",
     "apiBaseUrl":"https://api.openwhispr.com","appVersion":"1.2.7","language":"de",
     "cleanup":{"enabled":false,"language":"de","toneApplies":false,"customPrompt":null,"agentName":null},
     "dictionary":{"personal":[],"shared":[],"prompt":""},
     "snippets":[{"trigger":"my email","replacement":"a@b.co"}]}
    """

  static let openAIConfig = """
    {"version":2,"enabled":true,"engine":"openai","userId":"u1",
     "apiBaseUrl":"https://untrusted.example",
     "openAI":{"model":"gpt-4o-transcribe","cleanup":{"model":"gpt-5-mini","prompt":"Clean.","tones":{"casual":"Be casual."}}},
     "language":"de","cleanup":{"enabled":false},"dictionary":{"prompt":"Gizmo"}}
    """
  static let translatedConfig = validConfig.replacingOccurrences(
    of: #","futureField":1"#,
    with: #","translation":{"enabled":true,"prompt":"Translate the text into {{targetLanguage}}."},"futureField":1"#
  )

  static let promptedConfig = validConfig.replacingOccurrences(
    of: #""customPrompt":null,"agentName":null"#,
    with: #""customPrompt":"Write as {{agentName}} would.","agentName":"Jarvis""#
  )

  static func testConfig() {
    let config = DirectDictationConfig.decode(validConfig)
    expect(config?.userId, "u1", "userId")
    expect(config?.engine, .cloud(apiBaseURL: URL(string: "https://api.openwhispr.com")!), "cloud engine")
    expect(config?.cleanup, .init(enabled: true, language: "en", toneApplies: true), "cleanup")
    expect(config?.dictionary.personal, ["Kubernetes"], "personal")
    expect(config?.snippets, [.init(trigger: "my email", replacement: "a@b.co")], "snippets")
    expect(DirectDictationConfig.decode(nil) == nil, true, "nil json")
    expect(DirectDictationConfig.decode("{") == nil, true, "malformed")
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "\"version\":3", with: "\"version\":4")) == nil, true, "other version")
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "\"enabled\":true", with: "\"enabled\":false")) == nil, true, "disabled")
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "https://api.openwhispr.com", with: "http://evil.example")) == nil, true, "http refused")
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "https://api.openwhispr.com", with: "http://localhost:3000")) != nil, true, "localhost http allowed")
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "\"u1\"", with: "\"\"")) == nil, true, "empty user")
    let sparse = #"{"version":3,"enabled":true,"engine":"cloud","userId":"u1","apiBaseUrl":"https://api.openwhispr.com","cleanup":{"enabled":false},"dictionary":{},"snippets":[]}"#
    expect(DirectDictationConfig.decode(sparse)?.language == nil, true, "language optional")
    expect(DirectDictationConfig.decode(sparse)?.cleanup.toneApplies, false, "toneApplies defaults false")
    expect(DirectDictationConfig.decode(sparse)?.dictionary.prompt, "", "prompt defaults empty")
    // Pausing other audio is the user's choice: absent, false, or null keeps the handoff.
    expect(config?.pausesOtherAudio, false, "pauseOtherAudio defaults false")
    let pausingFalse = validConfig.replacingOccurrences(of: #","futureField":1"#, with: #","pauseOtherAudio":false"#)
    expect(DirectDictationConfig.decode(pausingFalse)?.pausesOtherAudio, false, "pauseOtherAudio false decodes")
    let pausingNull = validConfig.replacingOccurrences(of: #","futureField":1"#, with: #","pauseOtherAudio":null"#)
    expect(DirectDictationConfig.decode(pausingNull)?.pausesOtherAudio, false, "pauseOtherAudio null decodes false")
    let pausingTrue = validConfig.replacingOccurrences(of: #","futureField":1"#, with: #","pauseOtherAudio":true"#)
    expect(DirectDictationConfig.decode(pausingTrue)?.pausesOtherAudio, true, "pauseOtherAudio true decodes")
    let localPausing = localConfig.replacingOccurrences(
      of: #""snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#,
      with: #""snippets":[{"trigger":"my email","replacement":"a@b.co"}],"pauseOtherAudio":true}"#
    )
    expect(DirectDictationConfig.decode(localPausing)?.pausesOtherAudio, true, "local pauseOtherAudio true decodes")
    // Snapshots written before translation have no "translation": it decodes as off.
    expect(config?.translation, .init(enabled: false, prompt: ""), "translation missing decodes as off")
    expect(DirectDictationConfig.decode(sparse)?.translation, .init(enabled: false, prompt: ""), "sparse translation off")
    expect(DirectDictationConfig.decode(translatedConfig)?.translation,
           .init(enabled: true, prompt: "Translate the text into {{targetLanguage}}."), "translation decoded")
    // Apple Intelligence cleanup decodes optional/required specs and tone maps.
    expect(config?.appleCleanup, nil, "appleCleanup missing decodes as nil")
    let withApple = localConfig.replacingOccurrences(
      of: #""snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#,
      with: #""appleCleanup":{"instructions":"Clean up.","required":true,"customPrompt":true,"tones":{"formal":"Be formal.","empty":""}},"snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#
    )
    expect(
      DirectDictationConfig.decode(withApple)?.appleCleanup,
      .init(instructions: "Clean up.", required: true, customPrompt: true, tones: ["formal": "Be formal."]),
      "appleCleanup decodes instructions, required, customPrompt, and non-empty tones"
    )
    let emptyApple = localConfig.replacingOccurrences(
      of: #""snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#,
      with: #""appleCleanup":{"instructions":"","required":false},"snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#
    )
    expect(DirectDictationConfig.decode(emptyApple)?.appleCleanup, nil, "appleCleanup with empty instructions decodes as nil")

    expect(DirectDictationConfig.decode(openAIConfig)?.isOpenAI, true, "BYOK engine")
    expect(DirectDictationConfig.decode(openAIConfig)?.openAICleanup?.model, "gpt-5-mini", "BYOK cleanup")
    expect(DirectDictationConfig.decode(openAIConfig.replacingOccurrences(of: "gpt-4o-transcribe", with: "")), nil, "BYOK model required")

    // An earlier build's Offline profile block (the default prompt rendered with its transcript
    // block, not custom) never cleans, and the rest of that snapshot still decodes: the local
    // engine and the independent wand. The same block in a custom prompt, ordinary stock cleanup
    // and a dictionary hint carrying the sentence all keep their block.
    let retiredBlock = #"Fix the text.\n\n<transcript>\nThe transcript is in the next message.\n</transcript>\n\nRemove fillers."#
    let withAssistant = #""appleCleanup":{"instructions":"BLOCK","required":false},"assistant":{"prompt":{"prefix":"Be brief.","suffix":""}},"snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#
    let snippetsTail = #""snippets":[{"trigger":"my email","replacement":"a@b.co"}]}"#
    func snapshot(_ block: String, custom: Bool = false) -> DirectDictationConfig? {
      let apple = withAssistant.replacingOccurrences(of: "BLOCK", with: block).replacingOccurrences(
        of: #""required":false"#, with: custom ? #""required":false,"customPrompt":true"# : #""required":false"#)
      return DirectDictationConfig.decode(localConfig.replacingOccurrences(of: snippetsTail, with: apple))
    }
    let retired = snapshot(retiredBlock)
    expect(retired?.appleCleanup, nil, "retired Offline Apple block decodes as nil")
    expect(retired?.engine, DirectDictationConfig.decode(localConfig)?.engine, "retired Offline snapshot keeps the local engine")
    expect(retired?.assistant?.promptPrefix, "Be brief.", "retired Offline snapshot keeps the independent wand")
    expect(snapshot(retiredBlock, custom: true)?.appleCleanup?.customPrompt, true, "custom prompt block is kept")
    expect(snapshot("Fix the text.")?.appleCleanup?.instructions, "Fix the text.", "stock Apple block is kept")
    let hinted = #"Fix the text.\n\nThese words may appear: The transcript is in the next message."#
    expect(snapshot(hinted)?.appleCleanup?.instructions, "Fix the text.\n\nThese words may appear: The transcript is in the next message.", "a dictionary hint with the sentence keeps the stock block")

    // Goal: the keyboard's snapshot carries the speech prompt; older snapshots have none.
    let prompted = validConfig.replacingOccurrences(
      of: #","futureField":1"#, with: #","speechPrompt":"Sailing notes.","futureField":1"#)
    expect(DirectDictationConfig.decode(prompted)?.speechPrompt, "Sailing notes.", "speech prompt decoded")
    expect(config?.speechPrompt, "", "speech prompt missing decodes as empty")
    testDecodesLocalConfig()
    testDecodesCustomPrompt()
    testDecodesOlderSnapshot()
    testLocalNeedsNoApiBase()
    testRejectsVersion1()
    testRejectsUnknownEngine()
    testCloudStillNeedsHttps()
  }

  static func testDecodesLocalConfig() {
    let config = DirectDictationConfig.decode(localConfig)
    expect(config?.engine, .local(model: .parakeetV3, languageHint: "de"), "local: model and hint")
    expect(config?.userId, "u1", "local: userId kept")
    expect(config?.cleanup.enabled, false, "local: cleanup off")
    expect(config?.snippets, [.init(trigger: "my email", replacement: "a@b.co")], "local: snippets kept")
    let v2 = localConfig.replacingOccurrences(of: "parakeet-v3", with: "parakeet-v2")
      .replacingOccurrences(of: #""languageHint":"de""#, with: #""languageHint":null"#)
    expect(DirectDictationConfig.decode(v2)?.engine, .local(model: .parakeetV2, languageHint: nil), "local: v2, no hint")
    let ribbon1 = localConfig.replacingOccurrences(of: "parakeet-v3", with: "openwhispr-ribbon-1")
    expect(DirectDictationConfig.decode(ribbon1)?.engine, .local(model: .ribbon1, languageHint: "de"), "local: ribbon-1, hint")
    let ribbon1Auto = ribbon1.replacingOccurrences(of: #""languageHint":"de""#, with: #""languageHint":null"#)
    expect(DirectDictationConfig.decode(ribbon1Auto)?.engine, .local(model: .ribbon1, languageHint: nil), "local: ribbon-1, no hint")
    expect(DirectLocalModel.ribbon1.folderName, "openwhispr-ribbon-1", "ribbon-1 folder")
    expect(DirectLocalModel.parakeetV2.folderName, "parakeet-tdt-0.6b-v2", "v2 folder")
    expect(DirectLocalModel.parakeetV3.folderName, "parakeet-tdt-0.6b-v3", "v3 folder")
    let p110m = v2.replacingOccurrences(of: "parakeet-v2", with: "parakeet-110m")
    expect(DirectDictationConfig.decode(p110m)?.engine, .local(model: .parakeet110m, languageHint: nil), "local: 110m, no hint")
    expect(DirectLocalModel.parakeet110m.folderName, "parakeet-tdt-ctc-110m", "110m folder")
  }

  static func testDecodesCustomPrompt() {
    let cleanup = DirectDictationConfig.decode(promptedConfig)?.cleanup
    expect(cleanup?.customPrompt, "Write as {{agentName}} would.", "custom prompt decoded")
    expect(cleanup?.agentName, "Jarvis", "agent name decoded")
    expect(DirectDictationConfig.decode(validConfig)?.cleanup.customPrompt == nil, true, "no custom prompt")
  }

  /// What the previous app wrote, byte for byte but for the values: after an update the keyboard
  /// meets it until the app is next opened.
  static func testDecodesOlderSnapshot() {
    let older = #"{"version":2,"enabled":true,"disabledReason":null,"engine":"cloud","local":null,"userId":"u1","apiBaseUrl":"https://api.openwhispr.com","appVersion":"1.1.0","language":"en","cleanup":{"enabled":true,"language":"en","toneApplies":true},"dictionary":{"personal":[],"shared":[],"prompt":""},"snippets":[],"translation":{"enabled":false,"prompt":""},"assistant":null}"#
    let config = DirectDictationConfig.decode(older)
    expect(config?.cleanup, .init(enabled: true, language: "en", toneApplies: true), "version 2 still decodes")
  }

  static func testLocalNeedsNoApiBase() {
    let noBase = localConfig.replacingOccurrences(of: #""apiBaseUrl":"https://api.openwhispr.com","#, with: "")
    expect(noBase.contains("apiBaseUrl"), false, "fixture has no apiBaseUrl")
    expect(DirectDictationConfig.decode(noBase)?.engine, .local(model: .parakeetV3, languageHint: "de"), "local without apiBaseUrl decodes")
    let insecure = localConfig.replacingOccurrences(of: "https://api.openwhispr.com", with: "http://evil.example")
    expect(DirectDictationConfig.decode(insecure) != nil, true, "local ignores the base URL: nothing is sent to it")
  }

  static func testRejectsVersion1() {
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: "\"version\":3", with: "\"version\":1")) == nil, true, "cloud v1 refused")
    expect(DirectDictationConfig.decode(localConfig.replacingOccurrences(of: "\"version\":3", with: "\"version\":1")) == nil, true, "local v1 refused")
    let legacy = #"{"version":1,"enabled":true,"userId":"u1","apiBaseUrl":"https://api.openwhispr.com"}"#
    expect(DirectDictationConfig.decode(legacy) == nil, true, "a version 1 snapshot (no engine) refused")
  }

  static func testRejectsUnknownEngine() {
    expect(DirectDictationConfig.decode(validConfig.replacingOccurrences(of: #""engine":"cloud""#, with: #""engine":"whisper""#)) == nil, true, "unknown engine")
    // The current version with no "engine" key, otherwise the valid Cloud snapshot: refused, never read as
    // Cloud (the v1 case fails earlier, on its version).
    let noEngine = validConfig.replacingOccurrences(of: #""engine":"cloud","#, with: "")
    expect(noEngine.contains("\"engine\""), false, "fixture: no engine key")
    expect(noEngine.contains("\"version\":3"), true, "fixture: version 3")
    expect(DirectDictationConfig.decode(noEngine) == nil, true, "v3 snapshot without engine refused")
    expect(DirectDictationConfig.decode(localConfig.replacingOccurrences(of: "parakeet-v3", with: "parakeet-v9")) == nil, true, "unknown local model")
    expect(DirectDictationConfig.decode(localConfig.replacingOccurrences(of: #""local":{"model":"parakeet-v3","languageHint":"de"}"#, with: #""local":null"#)) == nil, true, "local without its model")
    let disabled = localConfig.replacingOccurrences(of: "\"enabled\":true", with: "\"enabled\":false")
      .replacingOccurrences(of: #""local":{"model":"parakeet-v3","languageHint":"de"}"#, with: #""local":null"#)
    expect(DirectDictationConfig.decode(disabled) == nil, true, "disabled local snapshot")
  }

  static func testCloudStillNeedsHttps() {
    for (base, accepted) in [("http://evil.example", false), ("ftp://api.openwhispr.com", false), ("https://", false),
                             ("http://localhost:3000", true), ("http://127.0.0.1:3000", true),
                             ("https://api.openwhispr.com", true)] {
      let json = validConfig.replacingOccurrences(of: "https://api.openwhispr.com", with: base)
      expect(DirectDictationConfig.decode(json) != nil, accepted, "cloud base \(base)")
    }
    let noBase = validConfig.replacingOccurrences(of: #""apiBaseUrl":"https://api.openwhispr.com","#, with: "")
    expect(DirectDictationConfig.decode(noBase) == nil, true, "cloud needs apiBaseUrl")
  }
}
