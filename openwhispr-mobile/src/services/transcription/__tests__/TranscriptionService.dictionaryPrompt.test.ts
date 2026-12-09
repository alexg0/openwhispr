/**
 * The dictionary prompt each transcription path actually sends: a long shared
 * list fills the Whisper decoder's window, and the user's own words always
 * survive, last.
 */
import * as FileSystem from 'expo-file-system/legacy';
import { BackgroundUploader } from '../../../../modules/background-uploader/src';
import { transcribeWithProvider } from '@/services/providers/ProviderExecution';
import { resolveMobileProviderRoute } from '@/lib/inferenceRouting';
import { TranscriptionService } from '../TranscriptionService';
import { useConfigStore } from '@/store/useConfigStore';
import type { TranscriptionRequest } from '../../../types';

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.2.1' } },
}));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ sessionCookie: 'test-session-cookie' }) },
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(),
  uploadAsync: jest.fn(),
  FileSystemUploadType: { MULTIPART: 1 },
  FileSystemSessionType: { FOREGROUND: 0 },
}));
jest.mock('../LocalWhisperService', () => ({ LocalWhisperService: {} }));
const mockLocalTranscribe = jest.fn(async () => ({ text: 'local text', duration: 1 }));
jest.mock('../LocalTranscriptionService', () => ({
  LocalTranscriptionService: {
    isAvailable: () => true,
    transcribe: (...args: unknown[]) => mockLocalTranscribe(...(args as [])),
  },
}));
jest.mock('@/lib/cleanupTranscript', () => ({ CLEANUP_TIMEOUT_MS: 30000 }));
jest.mock('../../../../modules/background-uploader/src', () => ({
  BackgroundUploader: { isAvailable: () => true, upload: jest.fn() },
}));
jest.mock('../../../../modules/audio-tools/src', () => ({
  AudioTools: { isAvailable: () => true, splitToChunks: jest.fn(), cleanup: jest.fn() },
}));
jest.mock('../../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { setItem: jest.fn() },
  APP_GROUP_KEYS: {},
}));

const PERSONAL = ['Piha', 'Biscuit'];
const WORKSPACE = Array.from({ length: 300 }, (_, i) => `ws${String(i).padStart(8, '0')}`);

let mockPersonal = PERSONAL;
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: {
    getState: () => ({ isLoaded: true, entries: mockPersonal.map((word) => ({ word })) }),
  },
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
let mockSharedWorkspace: string[] = [];
jest.mock('@/store/useSharedDictionaryStore', () => ({
  useSharedDictionaryStore: {
    getState: () => ({ hints: { space: [], workspace: mockSharedWorkspace } }),
  },
}));

const mockProviderRoute = {
  mode: 'providers',
  scope: 'dictation',
  providerId: 'groq',
  modelId: 'whisper-large-v3-turbo',
  endpoint: 'https://api.groq.com/openai/v1',
  credentialRef: 'provider.groq',
} as const;

jest.mock('@/lib/inferenceRouting', () => ({
  resolveMobileProviderRoute: jest.fn(async () => mockProviderRoute),
  getInferenceSelection: () => undefined,
  getPickedLocalModel: () => 'whisper-base',
}));
jest.mock(
  '@/services/providers/ProviderExecution',
  () => ({
    transcribeWithProvider: jest.fn(async () => ({ text: 'Direct provider transcript' })),
  }),
  { virtual: true },
);
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  clearKeyboardProviderRecovery: jest.fn(),
}));

let logSpy: jest.SpyInstance;

beforeEach((): void => {
  jest.clearAllMocks();
  mockSharedWorkspace = WORKSPACE;
  mockPersonal = PERSONAL;
  useConfigStore.setState({ config: null });
  // The service logs each upload; keep the test output quiet.
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({
    exists: true,
    isDirectory: false,
    uri: 'file:///recording.wav',
    size: 1024,
    modificationTime: 0,
  });
  jest.mocked(BackgroundUploader.upload).mockResolvedValue({
    status: 200,
    body: JSON.stringify({ text: 'Hello world.' }),
  });
});

afterEach((): void => {
  logSpy.mockRestore();
});

const recording = (provider: TranscriptionRequest['provider']): TranscriptionRequest => ({
  audioUri: 'file:///recording.wav',
  provider,
  requestContext: 'recording',
  inferenceRoute: provider === 'byok' ? mockProviderRoute : undefined,
});

function uploadedParameters(): Record<string, string> {
  const [call] = jest.mocked(BackgroundUploader.upload).mock.calls;
  return (call[0] as { parameters: Record<string, string> }).parameters;
}

// Shared words past the decoder's ~550-character window are never decoded, so
// every Whisper-style path stops the shared fill there.
const DECODER_WINDOW = 550;

function expectFilledEndingWithPersonal(prompt: string | undefined): void {
  expect(prompt?.endsWith(PERSONAL.join(', '))).toBe(true);
  expect(prompt?.length).toBeLessThanOrEqual(DECODER_WINDOW);
  expect(prompt?.length).toBeGreaterThan(DECODER_WINDOW - 12);
  expect(prompt?.startsWith(WORKSPACE[0])).toBe(true);
}

test('cloud request prompt ends with personal words', async (): Promise<void> => {
  await TranscriptionService.transcribe(recording('cloud'));
  const prompt = uploadedParameters().prompt;
  expectFilledEndingWithPersonal(prompt);
});

test('local transcription prompt ends with personal words', async (): Promise<void> => {
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  expectFilledEndingWithPersonal(options.prompt);
});

test('BYOK prompt ends with personal words', async (): Promise<void> => {
  await TranscriptionService.transcribe(recording('byok'));
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  expectFilledEndingWithPersonal(input.prompt);
});

// Three-character words: more than 100 of them fit the decoder window.
const SHORT_WORKSPACE = Array.from(
  { length: 150 },
  (_, i) => `w${i.toString(36).padStart(2, '0')}`,
);

test('cloud and local prompts stop at 100 terms in all, personal words included', async (): Promise<void> => {
  mockSharedWorkspace = SHORT_WORKSPACE;
  const expected = [...SHORT_WORKSPACE.slice(0, 98), ...PERSONAL].join(', ');
  await TranscriptionService.transcribe(recording('cloud'));
  expect(uploadedParameters().prompt).toBe(expected);
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  expect(options.prompt).toBe(expected);
});

test('BYOK prompt carries at most 100 shared words', async (): Promise<void> => {
  mockSharedWorkspace = SHORT_WORKSPACE;
  await TranscriptionService.transcribe(recording('byok'));
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  expect(input.prompt).toBe([...SHORT_WORKSPACE.slice(0, 100), ...PERSONAL].join(', '));
});

test('a personal-only prompt is the plain joined list', async (): Promise<void> => {
  mockSharedWorkspace = [];
  await TranscriptionService.transcribe(recording('cloud'));
  expect(uploadedParameters().prompt).toBe(PERSONAL.join(', '));
});

test('fused cleanup keeps personal words apart from at most 200 shared ones', async (): Promise<void> => {
  await TranscriptionService.transcribeWithCloudCleanup(recording('cloud'));
  const parameters = uploadedParameters();
  expect(JSON.parse(parameters.customDictionary)).toEqual(PERSONAL);
  // WORKSPACE words are 10 characters, so 200 of them land exactly on the 2,000-character cap.
  expect(JSON.parse(parameters.sharedDictionary)).toEqual(WORKSPACE.slice(0, 200));
  expectFilledEndingWithPersonal(parameters.prompt);
});

test('a personal-only fused request is what it always was', async (): Promise<void> => {
  mockSharedWorkspace = [];
  await TranscriptionService.transcribeWithCloudCleanup(recording('cloud'));
  const parameters = uploadedParameters();
  expect(parameters.customDictionary).toBe(JSON.stringify(PERSONAL));
  expect(parameters).not.toHaveProperty('sharedDictionary');
});

test('fused cleanup passes spoken language as cleanupLanguage without cleanupLocale', async (): Promise<void> => {
  await TranscriptionService.transcribeWithCloudCleanup({
    ...recording('cloud'),
    language: 'es',
  });
  const parameters = uploadedParameters();
  expect(parameters.cleanupLanguage).toBe('es');
  expect(parameters).not.toHaveProperty('cleanupLocale');
});

test('fused cleanup omits cleanupLanguage and cleanupLocale for auto language', async (): Promise<void> => {
  await TranscriptionService.transcribeWithCloudCleanup({
    ...recording('cloud'),
    language: 'auto',
  });
  const parameters = uploadedParameters();
  expect(parameters).not.toHaveProperty('cleanupLanguage');
  expect(parameters).not.toHaveProperty('cleanupLocale');
});

// Groq counts its 896-character prompt limit in UTF-8 bytes. This Ukrainian dictionary is 828
// characters, under the old 890-character cap, and 1,428 bytes: Groq refused it with 400
// invalid_prompt.
const UKRAINIAN = Array.from({ length: 60 }, (_, i) => `Українське${i}`);
// The first 37 words are 876 bytes; the 38th would take the prompt past 890.
const UKRAINIAN_WITHIN_GROQ_LIMIT = UKRAINIAN.slice(0, 37).join(', ');
const utf8Bytes = (text: string | undefined): number => Buffer.byteLength(text ?? '', 'utf8');

async function byokPrompt(route: Record<string, string>): Promise<string | undefined> {
  jest
    .mocked(resolveMobileProviderRoute)
    .mockResolvedValueOnce({ ...mockProviderRoute, ...route } as never);
  await TranscriptionService.transcribe(recording('byok'));
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  return input.prompt;
}

test("a BYOK Groq prompt of Cyrillic words stays within Groq's byte limit", async (): Promise<void> => {
  mockPersonal = UKRAINIAN;
  mockSharedWorkspace = [];
  expect(await byokPrompt({})).toBe(UKRAINIAN_WITHIN_GROQ_LIMIT);
});

test('a custom endpoint on api.groq.com gets the byte limit too', async (): Promise<void> => {
  mockPersonal = UKRAINIAN;
  mockSharedWorkspace = [];
  expect(await byokPrompt({ providerId: 'custom', modelId: 'whisper-large-v3' })).toBe(
    UKRAINIAN_WITHIN_GROQ_LIMIT,
  );
});

test("shared Cyrillic words fill Groq's decoder window in bytes", async (): Promise<void> => {
  mockSharedWorkspace = UKRAINIAN;
  const prompt = await byokPrompt({});
  // 22 shared words and the personal ones are 531 bytes; a 23rd would pass the window.
  expect(prompt).toBe([...UKRAINIAN.slice(0, 22), ...PERSONAL].join(', '));
  expect(utf8Bytes(prompt)).toBeLessThanOrEqual(DECODER_WINDOW);
});

test('a non-Groq BYOK prompt still counts characters', async (): Promise<void> => {
  mockPersonal = UKRAINIAN;
  mockSharedWorkspace = [];
  const prompt = await byokPrompt({
    providerId: 'openai',
    modelId: 'whisper-1',
    endpoint: 'https://api.openai.com/v1',
  });
  // 60 words of 11-12 characters fit the 900-character budget whole.
  expect(prompt).toBe(UKRAINIAN.join(', '));
  expect(utf8Bytes(prompt)).toBeGreaterThan(890);
});

test('custom Parakeet and OpenRouter BYOK routes omit the dictionary prompt', async (): Promise<void> => {
  mockPersonal = PERSONAL;
  mockSharedWorkspace = [];

  for (const route of [
    {
      providerId: 'custom',
      endpoint: 'http://192.168.0.217:8000/v1',
      modelId: 'nvidia/parakeet-tdt-0.6b-v3',
    },
    {
      providerId: 'custom',
      endpoint: 'http://192.168.0.217:8000/v1',
      modelId: 'nvidia/parakeet-tdt_ctc-1.1b',
    },
    {
      providerId: 'openrouter',
      endpoint: 'https://openrouter.ai/api/v1',
      modelId: 'openai/gpt-transcribe',
    },
    {
      providerId: 'custom',
      endpoint: 'https://openrouter.ai/api/v1',
      modelId: 'openai/gpt-transcribe',
    },
  ]) {
    jest.mocked(transcribeWithProvider).mockClear();
    expect(await byokPrompt(route)).toBeUndefined();
  }

  jest.mocked(transcribeWithProvider).mockClear();
  expect(
    await byokPrompt({
      providerId: 'custom',
      endpoint: 'http://192.168.0.217:8000/v1',
      modelId: 'whisper-1',
    }),
  ).toBe(PERSONAL.join(', '));
});

// Goal: let the user write a speech prompt, pick several languages with a preferred one, and send
// each speech model what its API allows.
const SPEECH_PROMPT = 'Notes from a sailing trip.';
const pickEnglishAndRussian = (): void =>
  useConfigStore.setState({
    config: {
      dictationLanguages: ['ru', 'en'],
      preferredLanguage: 'ru',
      speechPrompt: SPEECH_PROMPT,
    } as never,
  });

test('a BYOK take sends the written prompt, the picked languages and then the dictionary', async (): Promise<void> => {
  mockSharedWorkspace = [];
  pickEnglishAndRussian();
  await TranscriptionService.transcribe(recording('byok'));
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  expect(input.prompt).toBe(
    `${SPEECH_PROMPT}\nLanguages spoken: Russian (preferred), English.\nPiha, Biscuit`,
  );
  expect(input.language).toBeUndefined();
});

test('a language named for one take stands alone over the picked set', async (): Promise<void> => {
  mockSharedWorkspace = [];
  pickEnglishAndRussian();
  await TranscriptionService.transcribe({ ...recording('byok'), language: 'de' });
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  expect(input.language).toBe('de');
  expect(input.prompt).toBe(`${SPEECH_PROMPT}\nPiha, Biscuit`);
});

test('the on-device initial prompt is the written prompt, then the dictionary', async (): Promise<void> => {
  mockSharedWorkspace = [];
  pickEnglishAndRussian();
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  expect(options.prompt).toBe(`${SPEECH_PROMPT}\nPiha, Biscuit`);
});

test('the Cloud request is not sent the written prompt', async (): Promise<void> => {
  mockSharedWorkspace = [];
  pickEnglishAndRussian();
  await TranscriptionService.transcribe(recording('cloud'));
  expect(uploadedParameters().prompt).toBe(PERSONAL.join(', '));
});

// Goal: the written prompt and the picked set are dictation hints; an uploaded file keeps its
// dictionary-only prompt and only the language its caller named.
test('an uploaded file is sent no dictation steering, by BYOK or on the device', async (): Promise<void> => {
  mockSharedWorkspace = [];
  pickEnglishAndRussian();
  await TranscriptionService.transcribe({ ...recording('byok'), requestContext: 'file' });
  await TranscriptionService.transcribe({ ...recording('local'), requestContext: 'file' });
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, object];
  expect(input.prompt).toBe(PERSONAL.join(', '));
  expect(input.language).toBeUndefined();
  expect(input.languages).toBeUndefined();
  expect(options).toMatchObject({ prompt: PERSONAL.join(', '), dictation: false });
});

// The same goal: a fresh upload and its history retry keep the request they had, on both families.
test.each([
  ['Groq', mockProviderRoute],
  [
    'OpenAI gpt-transcribe',
    {
      ...mockProviderRoute,
      providerId: 'openai',
      modelId: 'gpt-transcribe',
      endpoint: 'https://api.openai.com/v1',
    },
  ],
])('a %s upload sends only a dictionary prompt and the named language', async (_, route) => {
  mockSharedWorkspace = [];
  // Far past the 900 characters an upload keeps, on gpt-transcribe too.
  mockPersonal = Array.from({ length: 300 }, (_, i) => `mine${i}`);
  pickEnglishAndRussian();
  jest.mocked(resolveMobileProviderRoute).mockResolvedValueOnce(route);
  await TranscriptionService.transcribe({
    ...recording('byok'),
    requestContext: 'file',
    language: 'de',
  });
  const [input] = jest.mocked(transcribeWithProvider).mock.calls[0];
  expect(input.language).toBe('de');
  expect(input.prompt).toMatch(/^mine0, mine1, /);
  expect(input.prompt!.length).toBeLessThanOrEqual(900);
  expect(input).not.toHaveProperty('languages');
  expect(input).not.toHaveProperty('keywords');
});

test('an on-device dictation take is marked as one', async (): Promise<void> => {
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, object];
  expect(options).toMatchObject({ dictation: true });
});

// Intent: beside a written prompt, even personal words are trimmed to
// what the decoder reads.
test('the on-device prompt fits the decoder window beside a written prompt', async (): Promise<void> => {
  mockPersonal = Array.from({ length: 100 }, (_, i) => `mine${i}`);
  useConfigStore.setState({ config: { speechPrompt: 'x'.repeat(500) } as never });
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  expect(options.prompt.startsWith(`${'x'.repeat(500)}\n`)).toBe(true);
  expect(options.prompt.length).toBeLessThanOrEqual(DECODER_WINDOW);
  expect(options.prompt).toContain('mine0, mine1');
  expect(options.prompt).not.toContain('mine99');
});

// A Chinese character costs a token or more, so a dense written prompt leaves less room than its
// length suggests.
test('a dense written prompt leaves the dictionary only what the decoder can still read', async (): Promise<void> => {
  mockPersonal = Array.from({ length: 100 }, (_, i) => `mine${i}`);
  useConfigStore.setState({ config: { speechPrompt: '海'.repeat(150) } as never });
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  const [written, words] = options.prompt.split('\n');
  expect(written).toBe('海'.repeat(150));
  // 150 characters at 3 each leave 99 of the 550.
  expect(words.length).toBeLessThanOrEqual(99);
  expect(words).toContain('mine0');
});

// A first entry that opens dense and ends in Latin is cut by what its kept characters cost.
test('a long mixed-script first word is cut to what is left beside the written prompt', async (): Promise<void> => {
  mockSharedWorkspace = [];
  mockPersonal = ['海'.repeat(40) + 'a'.repeat(600)];
  useConfigStore.setState({ config: { speechPrompt: 'x'.repeat(500) } as never });
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  // 49 units are left: 16 dense characters at 3 each.
  expect(options.prompt).toBe(`${'x'.repeat(500)}\n${'海'.repeat(16)}`);
});

// Intent: the written prompt comes first. On the device too, the app's estimate (3 of its 550 for
// each Chinese character) cuts a dense one at its end, keeping the first 183.
test('a dense written prompt too long for the decoder is cut at its end on the device', async (): Promise<void> => {
  useConfigStore.setState({
    config: { speechPrompt: '海'.repeat(110) + '山'.repeat(110) } as never,
  });
  await TranscriptionService.transcribe(recording('local'));
  const [, options] = mockLocalTranscribe.mock.calls[0] as unknown as [string, { prompt: string }];
  expect(options.prompt).toBe('海'.repeat(110) + '山'.repeat(73));
>>>>>>> 68fdb9ce (feat(mobile): speech prompt, dictionary and several dictation languages)
});
