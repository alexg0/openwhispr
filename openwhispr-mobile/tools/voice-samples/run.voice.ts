/**
 * On demand: cut the voice memos into reads, replay each through the app's on-device transcription
 * and cleanup, and score the results. Run with `npm run voice-samples`; see README.md.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { TranscriptionService } from '@/services/transcription/TranscriptionService';
import { tokenTimingsToWhisperSegments } from '@/services/transcription/parakeetSegments';
import { cleanupTranscript } from '@/lib/cleanupTranscript';
import type { LocalModelKey } from '@/lib/localModelCatalog';
import { Engine } from './engine';
import { assertOutsideCheckout } from './folders';
import { findReads, parseSilences } from './segment';
import { missingReads, summarize, type ReadInfo, type Row, type ScoredRow } from './summary';
import spec from './scripts.json';

const mockRun = promisify(execFile);

const samples = process.env.VOICE_SAMPLES_DIR ?? join(homedir(), 'OpenWhisprVoiceSamples');
const models = join(samples, 'models');
const mockWhisperModel = join(models, 'ggml-base.bin');
const build = join(samples, 'engine-build');
const mockWhisper = join(samples, 'whisper-build', 'voice-whisper');
const { version: whisperRn } = JSON.parse(
  readFileSync(join(__dirname, '../../node_modules/whisper.rn/package.json'), 'utf8'),
) as { version: string };

let mockEngine: Engine;
let mockModel: LocalModelKey = 'parakeet-v2';
let mockWords: string[] = [];
let mockReply: string | null = null;
let mockPrompts: string[] = [];
const mockCancelled = new Set<string>();

const mockParakeet = (wav: string, version: string, language?: string) =>
  mockEngine.request<{ text: string; tokenTimings: [] }>('parakeet', {
    wav,
    version,
    language,
    modelsDirectory: models,
  });

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/lib/permissions', () => ({ isNoSpeechError: () => false }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: null }) },
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: {
    getState: () => ({
      config: {
        cleanupEnabled: true,
        defaultMode: 'private',
        preferredLanguage: 'en',
        inference: {
          dictation: { mode: 'local', modelId: mockModel },
          cleanup: { mode: 'local' },
        },
      },
    }),
  },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'private' }) },
}));
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => undefined,
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: {
    getState: () => ({ isLoaded: true, entries: mockWords.map((word) => ({ word })) }),
  },
}));
jest.mock('@/store/useSharedDictionaryStore', () => ({
  useSharedDictionaryStore: {
    getState: () => ({ hints: { space: [], workspace: [] }, hiddenOnlyKeys: new Set() }),
  },
}));

// Imported by the transcription service for its cloud path only.
jest.mock('../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../modules/audio-tools/src', () => ({ AudioTools: {} }));
jest.mock('../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { getItem: () => null, setItem: () => undefined },
  APP_GROUP_KEYS: {},
}));

// The four native modules the on-device path reaches, answered by this Mac.
jest.mock('../../modules/parakeet-asr/src', () => ({
  ParakeetASR: {
    isAvailable: () => true,
    isModelDownloaded: async () => true,
    prepare: async () => undefined,
    release: async () => undefined,
    transcribe: (wav: string, version: string, options: { language?: string }) =>
      mockParakeet(wav, version, options.language),
  },
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'voice-samples:/',
  getInfoAsync: async () => ({ exists: true, size: 0 }),
  readDirectoryAsync: async () => ['base.bin'],
}));
jest.mock('whisper.rn', () => ({
  initWhisper: async () => ({
    release: async () => undefined,
    transcribe: (
      wav: string,
      options: { language: string; maxThreads: number; prompt?: string },
    ) => {
      mockPrompts.push(options.prompt ?? '');
      const args = [mockWhisperModel, wav, options.language, String(options.maxThreads)];
      return {
        promise: mockRun(mockWhisper, [...args, ...(options.prompt ? [options.prompt] : [])]).then(
          ({ stdout }) => ({ result: stdout }),
        ),
      };
    },
  }),
}));
// The native module under the app's own AppleLLM adapter, so its deadline and cancel still apply.
jest.mock('expo', () => {
  const actual = jest.requireActual('expo');
  const appleLLM = {
    getAvailability: () => mockEngine.request('availability'),
    countTokens: (request: object) => mockEngine.request('countTokens', { ...request }),
    detectLanguages: (text: string) => mockEngine.request('detectLanguages', { prompt: text }),
    generateText: async (request: { requestId?: string }) => {
      const reply = await mockEngine.request<{ text: string }>('generate', { ...request });
      if (!mockCancelled.has(request.requestId ?? '')) mockReply = reply.text.trim();
      return reply;
    },
    cancelGeneration: (requestId: string) => {
      mockCancelled.add(requestId);
      mockEngine.request('cancel', { requestId }).catch(() => undefined);
    },
  };
  return {
    ...actual,
    requireNativeModule: (name: string) =>
      name === 'AppleLLM' ? appleLLM : actual.requireNativeModule(name),
  };
});

function prepareTools(): void {
  mkdirSync(models, { recursive: true });
  execFileSync(
    'swift',
    [
      'build',
      '-c',
      'release',
      '--package-path',
      join(__dirname, 'engine'),
      '--scratch-path',
      build,
    ],
    { stdio: 'inherit' },
  );
  const whisper = join(__dirname, 'whisper');
  const whisperBuild = join(samples, 'whisper-build');
  execFileSync('cmake', ['-S', whisper, '-B', whisperBuild, '-DCMAKE_BUILD_TYPE=Release']);
  execFileSync('cmake', ['--build', whisperBuild, '--parallel'], { stdio: 'inherit' });
  if (!existsSync(mockWhisperModel)) {
    execFileSync('curl', [
      '-fL',
      '--retry',
      '3',
      '-o',
      mockWhisperModel,
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
    ]);
  }
}

async function cutReads(out: string) {
  const clips: { memo: (typeof memos)[number]; script: number; wav: string; info: ReadInfo }[] = [];
  for (const memo of memos) {
    const wav = join(out, 'clips', `${memo.label}.wav`);
    execFileSync('ffmpeg', [
      ...['-loglevel', 'error', '-y', '-i', join(samples, memo.file)],
      ...['-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav],
    ]);
    const silence = spawnSync(
      'ffmpeg',
      ['-i', wav, '-af', 'silencedetect=noise=-35dB:d=0.3', '-f', 'null', '-'],
      { encoding: 'utf8' },
    ).stderr;
    const heard = await mockParakeet(wav, 'v2', 'en');
    const words = tokenTimingsToWhisperSegments(heard.tokenTimings).map((s) => ({
      text: s.text,
      start: s.t0 / 100,
      end: s.t1 / 100,
    }));
    const scripts = spec.scripts.filter((s) => memo.scripts.includes(s.id));
    for (const read of findReads(words, parseSilences(silence), scripts)) {
      const clip = join(out, 'clips', `${memo.label}, script ${read.scriptId}.wav`);
      execFileSync('ffmpeg', [
        ...['-loglevel', 'error', '-y', '-i', wav],
        ...['-ss', read.start.toFixed(2), '-to', read.end.toFixed(2), '-c:a', 'pcm_s16le', clip],
      ]);
      clips.push({
        memo,
        script: read.scriptId,
        wav: clip,
        info: {
          memo: memo.label,
          script: read.scriptId,
          seconds: read.end - read.start,
          match: read.match,
          takes: read.takes,
          partial: read.partial,
          unheard: [],
        },
      });
    }
  }
  return clips;
}

const memos = spec.memos.map((m) => ({
  ...m,
  setup: m.setup as 'quiet' | 'noisy',
  label: `${m.setup}, ${m.headphones ? 'headphones' : 'no headphones'}`,
}));

async function cleaned(base: Omit<Row, 'stage' | 'output' | 'text'>, text: string): Promise<Row[]> {
  mockReply = null;
  let skipped: string | undefined;
  const result = await cleanupTranscript(text, {
    context: 'recording',
    includeSnippetTriggers: true,
    onSkipped: (reason) => (skipped = reason),
  });
  const rows: Row[] = [{ ...base, stage: 'cleaned', output: 'app', text: result, skipped }];
  if (mockReply !== null) {
    rows.push({ ...base, stage: 'cleaned', output: 'model', text: mockReply });
  }
  return rows;
}

function score(rows: Row[], out: string): ScoredRow[] {
  const file = join(out, 'rows.jsonl');
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const scored = execFileSync(
    'python3',
    [join(__dirname, 'score-wer.py'), file, join(__dirname, 'scripts.json')],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(out, 'scored.jsonl'), scored);
  return scored
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

it(
  'replays the voice memos',
  async () => {
    const absent = memos.filter((m) => !existsSync(join(samples, m.file))).map((m) => m.file);
    if (absent.length > 0) throw new Error(`Missing from ${samples}: ${absent.join(', ')}`);
    assertOutsideCheckout(samples, join(__dirname, '../../..'));
    prepareTools();
    const whisperVersion = execFileSync(mockWhisper, ['--version'], { encoding: 'utf8' }).trim();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const out = join(samples, 'results', stamp);
    mkdirSync(join(out, 'clips'), { recursive: true });
    mockEngine = new Engine(join(build, 'release', 'voice-engine'));

    try {
      const clips = await cutReads(out);
      const rows: Row[] = [];
      for (const dictionary of ['empty', 'names'] as const) {
        mockWords = dictionary === 'names' ? spec.dictionary : [];
        for (const engine of ['parakeet-v2', 'parakeet-v3', 'whisper-base'] as const) {
          mockModel = engine;
          for (const clip of clips) {
            mockPrompts = [];
            const { text, endpoint } = await TranscriptionService.transcribe({
              provider: 'local',
              audioUri: clip.wav,
              language: 'en',
              requestContext: 'recording',
            });
            // The row's labels must be what ran: the engine, and the words Whisper was given.
            expect(endpoint).toBe(engine);
            expect(mockPrompts).toHaveLength(engine === 'whisper-base' ? 1 : 0);
            for (const prompt of mockPrompts) {
              expect(spec.dictionary.filter((name) => prompt.includes(name))).toEqual(mockWords);
            }
            const base = { memo: clip.memo.label, script: clip.script, engine, dictionary };
            rows.push({ ...base, stage: 'transcript', output: 'transcript', text });
            rows.push({ ...base, stage: 'cleaned', output: 'uncleaned', text });
            rows.push(...(await cleaned(base, text)));
          }
        }
        for (const script of spec.scripts) {
          const base = { memo: null, script: script.id, engine: null, dictionary };
          rows.push(...(await cleaned(base, script.script)));
        }
      }

      const scored = score(rows, out);
      for (const { info } of clips) {
        const heard = scored.filter(
          (r) =>
            r.memo === info.memo &&
            r.script === info.script &&
            r.dictionary === 'empty' &&
            r.output === 'transcript',
        );
        info.unheard = heard[0].unheard.filter((w) => heard.every((r) => r.unheard.includes(w)));
      }
      const reads = clips.map((c) => c.info);
      const summary = summarize(scored, reads, memos, {
        version: whisperVersion,
        package: whisperRn,
      });
      writeFileSync(join(out, 'summary.md'), summary);
      process.stdout.write(`\n${join(out, 'summary.md')}\n`);

      // The summary is written first, so an incomplete run still says which reads are missing.
      expect(missingReads(reads, memos)).toEqual([]);
      const spoken = scored.filter((r) => r.memo !== null);
      for (const output of ['transcript', 'uncleaned', 'app']) {
        // 13 reads, each heard by three models, with and without the dictionary.
        expect(spoken.filter((r) => r.output === output)).toHaveLength(13 * 3 * 2);
      }
    } finally {
      mockEngine.close();
    }
  },
  60 * 60 * 1000,
);
