/**
 * OPEN-6 scenario "offline-no-network" / "airplane-mode-automatic": the real transcribeAndCleanup,
 * TranscriptionService and ReasoningService run with inert on-device models, and every boundary
 * that could carry audio or text off the phone (fetch, multipart upload, background upload, the
 * OpenWhispr API client) fails the test the moment it is called.
 */
import { snapshotProfileJob } from '@/lib/inferenceRouting';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { getLocalReasoningReadiness } from '@/lib/localReasoning';
import { AppleLLM } from '@/lib/appleLLM';

let mockConfig: Record<string, unknown> = {};
const sends: string[] = [];
const send = (name: string) => () => {
  sends.push(name);
  throw new TypeError('Network request failed');
};

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.2.1' } },
}));
jest.mock('expo/fetch', () => ({ fetch: (...a: unknown[]) => mockFetch('expo/fetch', a) }));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1000 })),
  uploadAsync: (...a: unknown[]) => mockFetch('uploadAsync', a),
  FileSystemUploadType: { MULTIPART: 1 },
  FileSystemSessionType: { FOREGROUND: 0 },
}));
jest.mock('../../../modules/background-uploader/src', () => ({
  BackgroundUploader: {
    isAvailable: () => true,
    upload: (...a: unknown[]) => mockFetch('backgroundUpload', a),
  },
}));
jest.mock('../../../modules/audio-tools/src', () => ({
  AudioTools: { isAvailable: () => true, splitToChunks: jest.fn(), cleanup: jest.fn() },
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { setItem: jest.fn() },
  APP_GROUP_KEYS: {},
}));
jest.mock('@/lib/apiClient', () => ({
  ...jest.requireActual('@/lib/apiClient'),
  api: {
    get: (...a: unknown[]) => mockFetch('api.get', a),
    post: (...a: unknown[]) => mockFetch('api.post', a),
    put: (...a: unknown[]) => mockFetch('api.put', a),
    patch: (...a: unknown[]) => mockFetch('api.patch', a),
    delete: (...a: unknown[]) => mockFetch('api.delete', a),
  },
}));
const mockFetch = (name: string, _args: unknown[]): never => send(name)() as never;
const mockLocalTranscribe = jest.fn(async () => ({
  text: 'um so we meet on tuesday',
  duration: 1,
}));
jest.mock('@/services/transcription/LocalTranscriptionService', () => ({
  LocalTranscriptionService: {
    isAvailable: () => true,
    transcribe: (...a: unknown[]) => mockLocalTranscribe(...(a as [])),
    prepareForLanguage: jest.fn(async () => undefined),
  },
}));
jest.mock('@/services/transcription/LocalWhisperService', () => ({ LocalWhisperService: {} }));
const mockApple = jest.fn(async () => ({ text: 'We meet on Tuesday.', model: 'apple' }));
jest.mock('@/services/reasoning/LocalReasoningService', () => ({
  ...jest.requireActual('@/services/reasoning/LocalReasoningService'),
  LocalReasoningService: { processText: (...a: unknown[]) => mockApple(...(a as [])) },
}));
jest.mock('@/lib/localReasoning', () => ({
  ...jest.requireActual('@/lib/localReasoning'),
  getLocalReasoningReadiness: jest.fn(),
  fitsLocalReasoningBudget: jest.fn(async () => true),
  fitsLocalCleanupOutput: jest.fn(async () => true),
  countLocalReasoningTokens: jest.fn(async () => null),
}));
jest.mock('@/lib/permissions', () => ({ isNoSpeechError: jest.fn(() => false) }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => ({ user: { id: 'u', isAnonymous: false }, sessionCookie: 'cookie' }),
  },
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: mockConfig }) },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => undefined,
}));

function job(profileId: string) {
  mockConfig = {
    cleanupEnabled: true,
    inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
    dictationProfiles: { activeId: profileId, profiles: [] },
  };
  const snapshot = snapshotProfileJob(true);
  if (!snapshot) throw new Error('profile job was not created');
  return { ...snapshot, audioUri: 'file://take.wav', requestContext: 'recording' as const };
}

async function run(profileId: string) {
  const pending = transcribeAndCleanup(job(profileId));
  const settled = pending.catch(() => undefined);
  await jest.runAllTimersAsync();
  await settled;
  return pending;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  sends.length = 0;
  (getLocalReasoningReadiness as jest.Mock).mockResolvedValue({
    status: 'ready',
    tokenCounting: true,
  });
  jest.spyOn(AppleLLM, 'detectLanguageCodes').mockResolvedValue(['en']);
  jest.spyOn(AppleLLM, 'supportsLocale').mockResolvedValue(true);
  jest.spyOn(globalThis, 'fetch').mockImplementation(send('fetch') as never);
});
afterEach(() => jest.useRealTimers());

describe('fail-on-send journey', () => {
  it('Offline transcribes and cleans on this phone with nothing sent', async () => {
    const result = await run('offline');

    expect(result.text).toBe('We meet on Tuesday.');
    expect(mockLocalTranscribe).toHaveBeenCalledTimes(1);
    expect(mockApple).toHaveBeenCalledTimes(1);
    expect(sends).toEqual([]);
  });

  it('Automatic with every send failing finishes on the phone, after exactly the sends it tried', async () => {
    const result = await run('automatic');

    expect(result.text).toBe('We meet on Tuesday.');
    expect(mockLocalTranscribe).toHaveBeenCalledTimes(1);
    expect(mockApple).toHaveBeenCalledTimes(1);
    expect(result.transcription.run?.fallbacks?.map((f) => f.stage)).toEqual([
      'transcription',
      'cleanup',
    ]);
    expect(sends.length).toBeGreaterThan(0);
  });
});
