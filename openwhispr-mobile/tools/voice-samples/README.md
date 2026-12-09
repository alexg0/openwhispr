# Voice sample test

An on-demand run that replays your own recordings through the app's on-device voice to text, alone
and followed by Apple Intelligence cleanup, and scores both. It is not part of `npm test`.
`npm run test:voice-samples` checks the scorer and needs only Python 3.

## What you need

- A Mac with macOS 26.4 or later and Apple Intelligence turned on
- Xcode, `cmake` and `ffmpeg` (`brew install cmake ffmpeg`), Python 3 and `npm ci`

## Record

Read each script in [`scripts.json`](scripts.json), saying its title first ("One, names"). Pause
about three seconds between takes and less than that within one. Reading a script again keeps the
later full take, unless it
lost words at its start or end; the run's reads table shows any that did. Save three memos in `~/OpenWhisprVoiceSamples`:

| File                               | Room  | Headphones | Scripts |
| ---------------------------------- | ----- | ---------- | ------- |
| `Openwhisper no headphones.m4a`    | quiet | no         | 1 to 5  |
| `Openwhisper headphones.m4a`       | quiet | yes        | 1 to 5  |
| `Openwhisper headphones noisy.m4a` | noisy | yes        | 1 to 3  |

## Run

```bash
npm run voice-samples
```

`VOICE_SAMPLES_DIR` points it at another folder, which must be outside this repository. The first run builds the engine and downloads the
speech models into that folder. Results land in `results/<time>/` there: `summary.md`, the scored
rows and the cut clips. **Recordings and results are personal: never commit or upload them.**

## How it works

- [`segment.ts`](segment.ts) finds each script in a memo from Parakeet v2's word times and cuts at
  the pauses.
- [`run.voice.ts`](run.voice.ts) runs the app's `TranscriptionService` and `cleanupTranscript`, with
  the app's native modules answered by the Mac: [`engine/`](engine) runs the same FluidAudio version
  for Parakeet and Apple's on-device model, and [`whisper/`](whisper) builds whisper.cpp from the app's
  `whisper.rn` sources for Whisper base, with the same decoding settings.
- [`score-wer.py`](score-wer.py) compares with the script (voice to text) or the expected cleaned
  text (cleanup). Case, punctuation, accents and digits against number words do not count.

## Limits

A Mac is not an iPhone, so the run says nothing about speed, capture or text insertion. Apple's model
words replies differently between runs.
