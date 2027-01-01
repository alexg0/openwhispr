# Contributing to OpenWhispr Mobile

Thanks for your interest in contributing. This guide covers everything you need to fork, build, and submit a PR.

The mobile app is maintained in `openwhispr-mobile/` inside the main OpenWhispr repository, but it has its own dependencies, lockfile, commands, CI checks, and release process. Run the commands below from `openwhispr-mobile/`.

## Prerequisites

All contributors need:

- Git
- Node.js 24.x and npm

For iOS development:

- macOS with [Xcode 27 or newer](https://docs.expo.dev/versions/v58.0.0/) (Expo SDK 58 builds against the iOS 27 SDK)
- Ruby and Bundler for the locked CocoaPods dependencies
- An iOS Simulator, or a physical device for device-only testing

The simulator does not require an Apple Developer account. A paid Apple Developer Program membership is required to sign a physical-device build because the keyboard, activity, and share extensions use an App Group capability.

For Android development:

- Android Studio with Android SDK 36
- An Android emulator or physical device

Android development does not require Xcode or an Apple Developer account. The EAS CLI is only required when working with EAS builds or submissions; it is not needed for normal local development.

## First-Time Setup

```bash
git clone https://github.com/<your-fork>/openwhispr.git
cd openwhispr/openwhispr-mobile
npm install
cp .env.example .env.local
```

The example uses the hosted OpenWhispr API and leaves optional integrations disabled. Edit `.env.local` only for the features or local identity values you need. Local environment files are ignored by Git. Personal provider and on-device development need no OpenWhispr production credentials. Enter provider keys only in the app, never in source, fixtures, or `EXPO_PUBLIC_` variables.

Install the locked Ruby dependencies before the first iOS build:

```bash
bundle install
```

The app's brand font, Yowza, is commercially licensed, so its files are not in the repository. `npm install` fetches them from a private release when your GitHub account has access (`npm run download:brand-fonts` fetches them again); without access the app uses Space Grotesk and works the same. The fonts are embedded when the native project is built, so rebuild with `npm run ios` after fetching them.

If you plan to build on a physical iOS device, configure a unique local identity and signing team first. See [Physical iOS Devices and Forks](#physical-ios-devices-and-forks).

## Development Workflow

```bash
npm start              # Start the Metro/Expo dev server
npm run ios            # Build and run on iOS (uses dev client)
npm run android        # Build and run on Android
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint
npm run format         # Prettier --check
npm run format:write   # Prettier --write
npm run check          # format + lint + typecheck + Expo Doctor
npm run clean          # format + lint + typecheck
```

`npm run ios` runs `expo run:ios`, which executes `expo prebuild` and compiles the native project. The keyboard extension is wired in by the config plugin at `plugins/keyboard-extension/withKeyboardExtension.js` during prebuild.

OpenWhispr uses custom native modules, so Expo Go is not a supported development environment. Use `npm run ios` or `npm run android` to create a development build.

The `android`, `ios`, and `prebuild` npm scripts use POSIX environment-variable syntax. On Windows, put `OPENWHISPR_APP_ENV=development` in `.env.local` and run `npx expo run:android` or `npx expo prebuild` directly. iOS builds still require macOS.

## Environment Variables

Use [.env.example](./.env.example) as the canonical variable reference. It groups configuration into:

- hosted API and transcription settings;
- optional Sentry, AppsFlyer, Superwall, RevenueCat, and Google Calendar integrations;
- keyboard audio behavior; and
- local bundle identifiers, URL schemes, and display names.

Variables prefixed with `EXPO_PUBLIC_` are embedded in the application bundle and must never contain secrets. Keep contributor-specific values in `.env.local`, which is ignored by Git.

Note sharing uses `https://notes.openwhispr.com` with the hosted production API. When setting a custom `EXPO_PUBLIC_API_URL`, also set `EXPO_PUBLIC_NOTES_URL` to the matching notes viewer before creating links. The viewer URL must use HTTPS, except HTTP on loopback for local development. Configure the backend's `SHARE_VIEWER_BASE_URL` to the same viewer so invitation emails open in the correct environment.

## Physical iOS Devices and Forks

The committed configuration contains OpenWhispr's production identifiers. Do not manually replace identifiers throughout the source. For a local physical-device build, set a unique identity in `.env.local`:

```dotenv
OPENWHISPR_IOS_BUNDLE_IDENTIFIER=com.example.openwhispr.dev
OPENWHISPR_SCHEME=example-openwhispr-dev
OPENWHISPR_DISPLAY_NAME=OpenWhispr Dev
OPENWHISPR_KEYBOARD_DISPLAY_NAME=OpenWhispr Dev
```

`app.config.js` derives matching bundle identifiers for the keyboard, activity, and share extensions and an App Group named `group.<bundle identifier>`. Override `OPENWHISPR_APP_GROUP_ID`, `OPENWHISPR_KEYBOARD_BUNDLE_IDENTIFIER`, or `OPENWHISPR_SHARE_BUNDLE_IDENTIFIER` only when your Apple configuration requires different values.

Verify the resolved configuration and generate the native project:

```bash
OPENWHISPR_APP_ENV=development npx expo config --type public
npm run prebuild:dev -- --clean
```

In the generated Xcode workspace, select your Apple development team for the main app, `OpenWhisprKeyboard`, `OpenWhisprActivity`, and `OpenWhisprShare` targets. Your team must own the bundle identifiers and App Group. The generated `ios/` directory is ignored by Git, so these local signing changes should not be committed.

Maintainers shipping a separate fork must also replace the organization-specific Expo owner, Apple team, EAS project, update URL, and App Store submission values in `app.base.json` and `eas.json`. Those release settings are separate from the local identity overrides above.

## Dependency Overrides

`package.json` can't carry comments, so the reason for each entry under `overrides` is kept here. Remove an override once the package it patches no longer needs it.

- `expo-router` → `@testing-library/react-native`: `expo-router` 58 declares `@testing-library/react-native >= 14.0.0` as a peer dependency while the test suite uses `13.3.3`. Drop this once the test suite upgrades to `@testing-library/react-native` 14.
- `parse5` → `8.1.1`: fixes the high advisory GHSA-wp8c-jm64-5g84, which has no fixed 7.x release. `jest-environment-jsdom` 30.5.2 (through `jest-expo`) pins `jsdom` 26, which asks for parse5 7. jsdom 27.0.1 moved to parse5 8 without changing its parser code, so jsdom 26 runs on 8.1.1; parse5 8 is ESM-only, which Node 24 loads through `require()`. Drop this once `jest-expo`'s jsdom asks for parse5 8.1.1 or later.

On Android, `plugins/android-appsflyer/withAndroidAppsFlyer.js` makes AppsFlyer use the Kotlin standard library version chosen by Expo's Gradle tooling. Recheck this override when upgrading `react-native-appsflyer`. The same plugin installs app-owned Android backup rules because Android accepts only one resource for each manifest attribute. The rules retain Expo SecureStore's preference allowlist and keep both SecureStore and AppsFlyer data out of backup and device transfer. The preference-only allowlist already excludes the AppsFlyer purchase database; Android lint rejects an explicit exclusion outside the allowlist. Recheck the rules if either SDK changes its backup configuration.

## Pull Request Checklist

Before submitting:

- [ ] `npm run check` passes
- [ ] `npm test -- --runInBand` passes
- [ ] No secrets, API keys, or credentials committed
- [ ] PR description explains the why, not just the what
- [ ] Screenshots or screen recordings included for UI changes

## Tests

The mobile test suite uses Jest. Run it locally with `npm test -- --runInBand`; the mobile CI workflow runs the same suite for mobile changes.

`npm run voice-samples` is a separate, on-demand run on a Mac that scores on-device voice to text and cleanup against your own recordings; see [`tools/voice-samples`](./tools/voice-samples/README.md). `npm run test:voice-samples` checks its scorer and needs Python 3. Its Swift engine pins the same FluidAudio version as `plugins/speaker-diarization`, so update the two together.

## Driving the iOS Simulator

`scripts/simulator.mjs` gives a check its own iOS simulator that can be tapped, typed into and read from the command line, with no Simulator window, nothing installed globally and no macOS Accessibility permission. Input, the accessibility tree and screenshots go through [AXe](https://github.com/cameroncooke/AXe) (GPL-3.0). The script downloads AXe at a pinned version into the simulator's home folder and checks it against its SHA-256 before first use; AXe is never committed or shipped with the app.

The simulator lives in its home folder's own device set: `OPENWHISPR_SIMULATOR_HOME`, or by default a folder for this checkout under the system temporary folder. Xcode and Simulator don't list it, and `booted` reaches only it, so checks with different homes never share a simulator. Keep the home outside the project folder: Metro watches the project, and a booted simulator takes a few gigabytes.

```bash
node scripts/simulator.mjs up                    # create, boot and wait; prints the UDID
node scripts/simulator.mjs check                 # type into Settings' search field and read it back
node scripts/simulator.mjs axe describe-ui       # accessibility tree as JSON; --agent for compact rows
node scripts/simulator.mjs axe tap --label Open  # tap by label, --value, --id or -x/-y points
node scripts/simulator.mjs axe type 'Hello'      # type with the hardware keyboard
node scripts/simulator.mjs axe tap --label r --element-type Button  # tap an on-screen key
node scripts/simulator.mjs axe screenshot --output screen.png
node scripts/simulator.mjs simctl listapps booted
node scripts/simulator.mjs down                  # delete the simulator
```

`axe` runs any AXe command (`axe --help` lists them) on the home's simulator and adds `--udid`; `simctl` runs `xcrun simctl` on the home's device set. A first boot can take several minutes while macOS checks the simulator's processes. `down` deletes the simulator and then waits up to three minutes for AXe's input service, which stops by itself once idle. Delete the home folder to remove the AXe download too.

To check a development build, build it for the simulator, start Metro, install the app, open its development-client link and confirm iOS's "Open in" prompt:

```bash
npm run prebuild:dev
(cd ios && xcodebuild -workspace OpenWhispr.xcworkspace -scheme OpenWhispr -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ~/Library/Developer/Xcode/DerivedData/OpenWhispr-simulator \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= build)
OPENWHISPR_APP_ENV=development npx expo start --dev-client --port 8081  # in another terminal
node scripts/simulator.mjs simctl install booted \
  ~/Library/Developer/Xcode/DerivedData/OpenWhispr-simulator/Build/Products/Debug-iphonesimulator/OpenWhispr.app
node scripts/simulator.mjs simctl openurl booted \
  'exp+openwhispr-mobile://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081'
node scripts/simulator.mjs axe tap --label Open --element-type Button
```

These settings sign the app and its extensions ad hoc, as Xcode's Sign to Run Locally does, so the build needs no Apple account, signing certificate, provisioning profile or Keychain access. Leaving `DEVELOPMENT_TEAM` empty keeps Xcode from looking for the project's team. Ad-hoc signing embeds each target's entitlements in its binary under a placeholder team ID, and the simulator honors them: the app gets its keychain, which Expo SecureStore uses for onboarding progress, the sign-in session and provider keys, and the app and keyboard share their App Group. A build made with `CODE_SIGNING_ALLOWED=NO` carries no entitlements, so SecureStore fails and onboarding stops on its first screen with "Could not save your progress. Try again."

On its first launch the app opens the development menu's introduction; `axe tap --label Continue` and then `axe tap --label Close` dismiss it.

When a label matches more than one element, as some Settings rows do, tap by reference instead: `axe describe-ui --agent --view navigation` prints each element as a row starting with a reference such as `e25`, and a `snapshotID`; `axe tap --agent --ref e25 --snapshot-id <snapshotID>` taps that element.

To use the OpenWhispr keyboard, add it in Settings → General → Keyboard → Keyboards → Add New Keyboard (search for OpenWhispr), focus a text field and tap the `Next keyboard` button. The keyboard runs in its own process, so `describe-ui` doesn't list its keys: find them in a screenshot and tap them with `-x`/`-y`, in points (screenshot pixels divided by the device's scale, 3 on the default device). Read what it typed from the text field's value in `describe-ui`.

The keyboard dictates, and tells the app it is in use, only with Full Access: in the same Keyboards list, open OpenWhispr Dev and turn on Allow Full Access, then tap Allow. `describe-ui` doesn't list that switch, and a short tap at its point didn't turn it on; a press held for a quarter of a second did (`axe touch -x <x> -y <y> --down --up --delay 0.25`). With Full Access on, onboarding's "Switch to OpenWhispr" step moves on by itself once the OpenWhispr keyboard appears.

The development client's floating Tools button can cover a button near the top right of the screen, such as onboarding's Skip, and `axe tap` then refuses to tap it; drag the Tools button aside with `axe swipe --start-x <x> --start-y <y> --end-x <x> --end-y <y> --duration 0.8`.

### Dictating without the Mac's microphone or an account

A simulator records from the Mac's own input. To dictate in one with neither that microphone nor an account, stage disposable speech and run a stand-in provider:

```bash
node scripts/simulator.mjs provider --log ~/provider-requests.jsonl  # in another terminal; prints its address
node scripts/simulator.mjs speech 'Send the quarterly numbers to Dana by Friday.'
node scripts/simulator.mjs speech --file take.m4a   # or a recording of your own
node scripts/simulator.mjs speech --clear
```

`speech` has macOS `say` speak the text, or converts the file, into a 16 kHz mono WAV in the installed app's Library folder. While one is there, a Simulator build's warm mic, which records every take from the keyboard, a handoff or the app, plays it from the start of each take. It runs under a playback audio session and records the staged speech instead of the input node, so neither the app nor the simulator starts the Mac's input. Stage it before the app opens its microphone: a microphone already open keeps its input until it closes, after its idle time or when the app quits. Device builds leave the staged-speech microphone out (`modules/app-group-storage/ios/SimulatedMicrophone.swift`).

`provider` answers on 127.0.0.1 as an OpenAI-compatible server. With the Custom dictation profile, open Account → AI Models and set Dictation, and Text Cleanup if you want cleanup requests, to Bring Your Own Key with the Custom provider, the printed server URL (`http://127.0.0.1:8790/v1`) and model ID `stand-in`, with no key. Transcriptions get `--transcript`, cleanup and other chat requests get `--reply` (the transcript unless set), and each request becomes one JSON line in the log: its path, its form fields or JSON body (the cleanup's system prompt included) and the uploaded audio's size and SHA-256; `--audio-dir` keeps the audio. A key is never written to the log, only whether one was sent. Ctrl-C stops it.

## Reporting Bugs and Requesting Features

Use the GitHub issue templates. For security issues, follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.

## Provider development

Mobile owns its provider code: the catalog is `src/config/providerCatalog.json`, routing is `src/lib/mobileProviders.ts`, and endpoint rules are `src/lib/providerEndpoints.ts`. The catalog is a trimmed copy of the desktop registry's OpenAI, Groq and Anthropic entries; update it by hand when those models change. Anthropic requests go to the Messages API, and an Anthropic entry's `thinkingOff` is copied from desktop's: the value that turns thinking off, absent for models that take none. Copy desktop's `"legacy": true` flags too: the model picker lists a legacy model only while it is the selection. When a provider shuts a model down, remove it and add it to `src/lib/retiredModels.ts`, which moves saved selections to its replacement.

The notes prompts are copies too. `src/lib/notes/generateNotesPrompt.ts` carries desktop's nothing-to-summarize rule and marker (`NOTHING_TO_SUMMARIZE`, `isNothingToSummarizeReply`) and its owner-and-deadline rule from `src/helpers/builtinActions.js` and `src/stores/actionProcessingStore.ts`; update them by hand when desktop's change.

So is the speaker-turn split. `src/lib/diarization/sentenceBoundaries.ts` copies desktop's `src/helpers/sentenceBoundaries.js`, and `src/lib/diarization/turnSplit.ts` ports `src/helpers/diarizationTurnSplit.js` without the provider sentence times mobile never receives; mobile splits turns of 8 to 30 s. Update them by hand when desktop's change.

From `openwhispr-mobile`, run:

```bash
npm test -- --runInBand
npm run typecheck
npm run lint
npm run format
EXPO_NO_DOTENV=1 SENTRY_DISABLE_AUTO_UPLOAD=true OPENWHISPR_APP_ENV=production npx expo export --platform ios --output-dir /tmp/openwhispr-mobile-export
python3 modules/background-uploader/tests/run-provider-transport-tests.py
```

The native transport regression requires macOS, Python 3, and Xcode Command Line Tools. It compiles Foundation-only Swift and uses local HTTP servers with synthetic credentials to check redirect refusal (including same-origin redirects), response redaction, the 300 s idle and 10 min total time limits, background-expiry and untrusted-certificate errors, the native 25 MB audio cap, private-host rules, and secret-free recovery metadata. Mobile CI runs it on a macOS runner. It does not replace compiling the Expo module for iOS or testing background URLSession on a device.

Build a fresh native iOS app after changing any native module or config plugin. Do not use a JavaScript-only update to introduce the provider request transport.

Provider diagnostics are explicit user actions and may incur provider charges. Tests use mocks and synthetic credentials. Before a release, check all five providers (OpenAI, Groq, Anthropic, OpenRouter and a Custom server) with your own provider accounts on a physical device. Never paste keys, tokens, transcript content, or raw provider responses into test artifacts or logs.
