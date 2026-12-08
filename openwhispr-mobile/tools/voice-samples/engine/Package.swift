// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "voice-engine",
  platforms: [.macOS("26.4")],
  dependencies: [
    // The version plugins/speaker-diarization pins for the iPhone app.
    .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.15.4")
  ],
  targets: [
    .executableTarget(
      name: "voice-engine",
      dependencies: [.product(name: "FluidAudio", package: "FluidAudio")],
      swiftSettings: [.swiftLanguageMode(.v5)]
    )
  ]
)
