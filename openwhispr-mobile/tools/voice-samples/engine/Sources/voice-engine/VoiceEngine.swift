import FluidAudio
import Foundation
import FoundationModels

// Runs the iPhone app's native speech and cleanup calls on a Mac, one JSON request per stdin line.
// The calls mirror modules/parakeet-asr/ios and modules/apple-llm/ios, which need UIKit and Expo.

private struct Request: Decodable {
  var id: Int
  var op: String
  var wav: String?
  var version: String?
  var language: String?
  var modelsDirectory: String?
  var instructions: String?
  var prompt: String?
  var temperature: Double?
  var maxTokens: Int?
  var requestId: String?
}

private struct EngineError: Error {
  let code: String
  let message: String
}

// The generations still running, so a cancel can reach one and a finished one is forgotten.
private actor Generations {
  private var running: [String: Task<Void, Never>] = [:]

  func start(_ requestId: String, _ work: @escaping @Sendable () async -> Void) {
    // The task cannot remove itself before it is stored: both run on this actor.
    running[requestId] = Task {
      await work()
      running[requestId] = nil
    }
  }

  func cancel(_ requestId: String) {
    running[requestId]?.cancel()
  }
}

@main
private struct VoiceEngine {
  static func main() async {
    var parakeet: (version: String, manager: AsrManager)?
    // Generation runs beside this loop, so a cancel can be read while the model is still writing.
    let generations = Generations()
    while let line = readLine() {
      guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else {
        continue
      }
      do {
        let result: Any
        switch request.op {
        case "parakeet":
          let version = request.version ?? "v2"
          if parakeet?.version != version {
            await parakeet?.manager.cleanup()
            parakeet = (version, try await load(version, in: request.modelsDirectory ?? "."))
          }
          result = try await transcribe(request, with: parakeet!.manager, version: version)
        case "availability":
          let model = SystemLanguageModel.default
          result = [
            "status": model.isAvailable ? "available" : "unavailable",
            "contextSize": model.contextSize,
            "tokenCounting": true,
          ]
        case "countTokens":
          let model = SystemLanguageModel.default
          var count = try await model.tokenCount(for: request.prompt ?? "")
          if let instructions = request.instructions, !instructions.isEmpty {
            count += try await model.tokenCount(for: instructions)
          }
          result = count
        case "detectLanguages":
          result = SpokenLanguage.names(in: request.prompt ?? "")
        case "generate":
          await generations.start(request.requestId ?? "\(request.id)") { await generate(request) }
          continue
        case "cancel":
          await generations.cancel(request.requestId ?? "")
          result = [String: String]()
        default:
          throw EngineError(code: "UNKNOWN_OP", message: request.op)
        }
        reply(["id": request.id, "result": result])
      } catch let error as EngineError {
        reply(["id": request.id, "error": ["code": error.code, "message": error.message]])
      } catch {
        reply(["id": request.id, "error": ["code": "ENGINE_FAILED", "message": "\(error)"]])
      }
    }
  }

  private static func generate(_ request: Request) async {
    do {
      let session = LanguageModelSession(instructions: request.instructions ?? "")
      let response = try await session.respond(
        to: request.prompt ?? "",
        options: GenerationOptions(
          temperature: request.temperature,
          maximumResponseTokens: request.maxTokens
        )
      )
      reply([
        "id": request.id,
        "result": ["text": response.content, "model": "apple-foundation-models"],
      ])
    } catch {
      let code = error is CancellationError ? "APPLE_LLM_CANCELLED" : "APPLE_LLM_FAILED"
      reply(["id": request.id, "error": ["code": code, "message": "\(error)"]])
    }
  }

  private static func load(_ version: String, in modelsDirectory: String) async throws -> AsrManager {
    let asrVersion: AsrModelVersion = version == "v3" ? .v3 : .v2
    let directory = URL(fileURLWithPath: modelsDirectory, isDirectory: true)
      .appendingPathComponent("parakeet-tdt-0.6b-\(version)", isDirectory: true)
    let models = try await AsrModels.downloadAndLoad(
      to: directory, version: asrVersion, encoderPrecision: .int8)
    let manager = AsrManager()
    try await manager.loadModels(models)
    return manager
  }

  private static func transcribe(
    _ request: Request, with manager: AsrManager, version: String
  ) async throws -> [String: Any] {
    var state = TdtDecoderState.make()
    let language: Language? =
      version == "v3" ? request.language.flatMap { Language(rawValue: $0) } : nil
    let result = try await manager.transcribe(
      URL(fileURLWithPath: request.wav ?? ""), decoderState: &state, language: language)
    return [
      "text": result.text,
      "tokenTimings": (result.tokenTimings ?? []).map {
        ["token": $0.token, "startTime": $0.startTime, "endTime": $0.endTime]
      },
    ]
  }

  // Marked so the caller can tell a reply from a library's own printing.
  private static func reply(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
    FileHandle.standardOutput.write(Data("@@".utf8) + data + Data("\n".utf8))
  }
}
