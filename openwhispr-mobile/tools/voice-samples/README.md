# Voice sample test

An on-demand run that replays your own recordings through the app's on-device voice to text, alone
and followed by Apple Intelligence cleanup, and scores both. It is not part of `npm test`.

## What you need

- A Mac with macOS 26.4 or later and Apple Intelligence turned on
- Xcode, `ffmpeg`, `whisper-cli` (`brew install ffmpeg whisper-cpp`), Python 3 and `npm ci`

## Record

Read each script in [`scripts.json`](scripts.json), saying its title first ("One, names") and
pausing about two seconds between scripts. Reading a script again keeps the later take. Save three
memos in `~/OpenWhisprVoiceSamples`:

| File                               | Room  | Headphones | Scripts |
| ---------------------------------- | ----- | ---------- | ------- |
| `Openwhisper no headphones.m4a`    | quiet | no         | 1 to 5  |
| `Openwhisper headphones.m4a`       | quiet | yes        | 1 to 5  |
| `Openwhisper headphones noisy.m4a` | noisy | yes        | 1 to 3  |

## Run

```bash
npm run voice-samples
```

`VOICE_SAMPLES_DIR` points it at another folder. The first run builds the engine and downloads the
speech models into that folder. Results land in `results/<time>/` there: `summary.md`, the scored
rows and the cut clips. **Recordings and results are personal: never commit or upload them.**

## How it works

- [`segment.ts`](segment.ts) finds each script in a memo from Parakeet v2's word times and cuts at
  the pauses.
- [`run.voice.ts`](run.voice.ts) runs the app's `TranscriptionService` and `cleanupTranscript`, with
  the app's native modules answered by the Mac: [`engine/`](engine) runs the same FluidAudio version
  for Parakeet and Apple's on-device model, and `whisper-cli` runs Whisper base.
- [`score-wer.py`](score-wer.py) compares with the script (voice to text) or the expected cleaned
  text (cleanup). Case, punctuation, accents and digits against number words do not count.

## Limits

A Mac is not an iPhone, so the run says nothing about speed, capture or text insertion. The Mac's
whisper.cpp is newer than the one in the app. Apple's model words replies differently between runs.
