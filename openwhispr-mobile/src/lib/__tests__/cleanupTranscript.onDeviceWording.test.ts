/**
 * On-Device cleanup runs through the real retry policy, reasoning routing and
 * Apple Intelligence wrapper; only the native module is faked. A slow or failed
 * run must hand back the raw transcript after one attempt, since a retry would
 * meet the same refusal or time out again.
 */
import { CLEANUP_TIMEOUT_MS, cleanupTranscript } from '@/lib/cleanupTranscript';

interface MockNativeAppleLLM {
  getAvailability: jest.Mock;
  countTokens: jest.Mock;
  generateText: jest.Mock;
  cancelGeneration: jest.Mock;
  detectLanguages: jest.Mock;
}

jest.mock('expo', () => {
  const native: MockNativeAppleLLM = {
    getAvailability: jest.fn(),
    countTokens: jest.fn(),
    generateText: jest.fn(),
    cancelGeneration: jest.fn(),
    detectLanguages: jest.fn(),
  };
  return { requireNativeModule: (): MockNativeAppleLLM => native, mockNative: native };
});
// The Cloud client imports expo/fetch, which needs the real expo package; an
// On-Device cleanup never reaches it.
jest.mock('@/lib/apiClient', () => ({ api: { post: jest.fn() } }));
// accountAccess pulls in the router for its sign-in alert; stub it here.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
let mockCustomPrompt: string | undefined;
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => mockCustomPrompt,
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: {
    getState: () => ({
      config: { cleanupEnabled: true, defaultMode: 'private', preferredLanguage: 'zh-TW' },
    }),
  },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'private' }) },
}));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'u', isAnonymous: false } }) },
}));

/**
 * The stock on-device cleanup keeps the transcript when Apple's reply changes the wording; a
 * custom prompt is the user's own and is never held to it. Only the native module is faked.
 */
const { mockNative } = jest.requireMock<{ mockNative: MockNativeAppleLLM }>('expo');
const onDeviceRoute = { mode: 'local', scope: 'cleanup' } as const;

beforeEach(() => {
  jest.clearAllMocks();
  mockCustomPrompt = undefined;
  mockNative.getAvailability.mockResolvedValue({
    status: 'available',
    contextSize: 4096,
    tokenCounting: true,
  });
  mockNative.countTokens.mockResolvedValue(10);
  mockNative.detectLanguages.mockResolvedValue(['Chinese']);
});

async function run(raw: string, reply: string): Promise<{ text: string; skipped: string[] }> {
  mockNative.generateText.mockResolvedValue({ text: reply, model: 'apple-foundation-models' });
  const skipped: string[] = [];
  const text = await cleanupTranscript(raw, {
    inferenceRoute: onDeviceRoute,
    onSkipped: (reason) => skipped.push(reason),
  });
  return { text, skipped };
}

const WORDING = 'Cleanup changed your wording. Your raw transcript is saved.';

it('keeps the transcript when stock cleanup altered the wording', async () => {
  expect(await run('Alice pays Bob 100', 'Bob pays Alice 100.')).toEqual({
    text: 'Alice pays Bob 100',
    skipped: [WORDING],
  });
});

it('returns the cleaned reply when stock cleanup only removed fillers', async () => {
  expect(await run('um Alice pays Bob 100', 'Alice pays Bob 100.')).toEqual({
    text: 'Alice pays Bob 100.',
    skipped: [],
  });
});

it('accepts the Traditional characters the Chinese setting asks for', async () => {
  expect(await run('嗯 会议 明天 开始', '會議明天開始。')).toEqual({
    text: '會議明天開始。',
    skipped: [],
  });
});

it('sends the saved language instruction with a custom prompt and takes its rewrite', async () => {
  mockCustomPrompt = 'Rewrite as a formal email.';
  mockNative.generateText.mockResolvedValue({
    text: 'Dear Sam, the meeting is tomorrow.',
    model: 'apple-foundation-models',
  });
  const skipped: string[] = [];
  const text = await cleanupTranscript('hey sam meeting tomorrow', {
    inferenceRoute: onDeviceRoute,
    onSkipped: (reason) => skipped.push(reason),
  });
  expect(text).toBe('Dear Sam, the meeting is tomorrow.');
  expect(skipped).toEqual([]);
  const { instructions } = mockNative.generateText.mock.calls[0][0] as { instructions: string };
  expect(instructions).toContain('Rewrite as a formal email.');
  expect(instructions).toContain("The user's preferred language is Traditional Chinese");
  expect(instructions).not.toContain('keep every word');
});
