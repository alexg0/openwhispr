/**
 * Offline and Automatic through the real transcribeAndCleanup, TranscriptionService and
 * ReasoningService with inert on-device models. The service layer is exercised, not Home, the
 * keyboard, native transfer, usage, analytics or Backup. Every outgoing call (fetch, multipart
 * upload, background upload, the OpenWhispr API client) is recorded by name and fails with a
 * network error; the workspace policy read answers a fixed unmanaged account so Automatic reaches
 * its providers.
 */
import { snapshotNamedProfileJob, snapshotProfileJob } from '@/lib/inferenceRouting';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { getLocalReasoningReadiness } from '@/lib/localReasoning';
import { AppleLLM } from '@/lib/appleLLM';
import { processNativeAppTake } from '@/lib/processNativeAppTake';

let mockConfig: Record<string, unknown> = {};
const sends: string[] = [];
const policyReads: string[] = [];
let speechSucceeds = false;
const providerRequests: Array<{ url: string; parameters?: Record<string, string> }> = [];
const send = (name: string) => () => {
  sends.push(name);
  throw new TypeError('Network request failed');
};

jest.mock('expo-sqlite/localStorage/install', () => ({}));
jest.mock('@/services/providers/ProviderCredentials', () => ({
  ...jest.requireActual('@/services/providers/ProviderCredentials'),
  getProviderCredential: jest.fn(async () => ({ apiKey: 'sk-disposable' })),
}));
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
    requestProvider: (...a: unknown[]) =>
      mockFetch(`requestProvider ${new URL((a[0] as { url: string }).url).pathname}`, a),
    cancelProviderRequest: jest.fn(),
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
const mockFetch = (name: string, args: unknown[]): unknown => {
  if (name === 'api.get' && args[0] === '/api/workspace-policy') {
    policyReads.push(name);
    return { data: { managed: false, policy: null, policyUpdatedAt: null } };
  }
  if (name.startsWith('requestProvider')) {
    const request = args[0] as { url: string; parameters?: Record<string, string> };
    providerRequests.push(request);
    // A BYOK speech request can succeed so the take reaches its Cloud cleanup request.
    if (speechSucceeds && new URL(request.url).pathname.endsWith('/transcriptions')) {
      return Promise.resolve({
        status: 200,
        body: '{"text":"um so we meet on tuesday"}',
        url: request.url,
        headers: {},
      });
    }
  }
  return send(name)();
};
const mockLocalTranscribe = jest.fn(async () => ({
  text: 'um so we meet on tuesday',
  provider: 'local' as const,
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
// The policy cache compares the signed-in user by reference, so the fixture keeps one object.
const mockSignedIn = { user: { id: 'u', isAnonymous: false }, sessionCookie: 'cookie' };
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => mockSignedIn },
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

// Automatic is withheld from the profile lists, so its fallback engine is exercised by handing the
// built-in profile straight to the job snapshot, the seam the job snapshot uses.
function engineJob(profileId: string) {
  if (profileId !== 'automatic') return snapshotProfileJob(true);
  const { DEFAULT_DICTATION_PROFILES } = jest.requireActual('../dictationProfiles');
  const automatic = DEFAULT_DICTATION_PROFILES.find(
    (profile: { id: string }) => profile.id === 'automatic',
  );
  return snapshotNamedProfileJob(automatic, true);
}

function job(profileId: string) {
  mockConfig = {
    cleanupEnabled: true,
    inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
    dictationProfiles: { activeId: profileId, profiles: [] },
  };
  const snapshot = engineJob(profileId);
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

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
  jest.useFakeTimers();
  jest.clearAllMocks();
  sends.length = 0;
  policyReads.length = 0;
  providerRequests.length = 0;
  speechSucceeds = false;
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

    // Default Offline cleanup types the recognizer's text, so Apple's model is never asked.
    expect(result.text).toBe('um so we meet on tuesday');
    expect(mockLocalTranscribe).toHaveBeenCalledTimes(1);
    expect(mockApple).not.toHaveBeenCalled();
    expect(sends).toEqual([]);
    expect(policyReads).toEqual([]);
  });

  it('Automatic with every send failing finishes on the phone', async () => {
    const result = await run('automatic');

    expect(result.text).toBe('um so we meet on tuesday');
    expect(mockLocalTranscribe).toHaveBeenCalledTimes(1);
    expect(mockApple).not.toHaveBeenCalled();
    expect(result.transcription.run?.fallbacks?.map((f) => f.stage)).toEqual([
      'transcription',
      'cleanup',
    ]);
    // One speech request and one cleanup request: a network failure is never retried online.
    expect(sends).toEqual([
      'requestProvider /v1/audio/transcriptions',
      'requestProvider /v1/chat/completions',
    ]);
  });

  it('Your setting with BYOK speech and Cloud cleanup puts the profile speech JSON on the native multipart request', async () => {
    mockConfig = {
      cleanupEnabled: true,
      inference: {
        dictation: {
          mode: 'providers',
          providerId: 'groq',
          modelId: 'whisper-large-v3-turbo',
          credentialRef: 'provider.groq',
        },
        cleanup: { mode: 'openwhispr' },
      },
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            speechOptions: { customJson: '{"temperature": 0.2, "response_format": "json"}' },
          },
        ],
      },
    };
    speechSucceeds = true;
    const snapshot = snapshotProfileJob(true);
    expect(snapshot?.provider).toBe('byok');
    expect(snapshot?.cleanupRoute).toMatchObject({ mode: 'openwhispr', scope: 'cleanup' });

    const pending = transcribeAndCleanup({
      ...snapshot!,
      audioUri: 'file://take.wav',
      requestContext: 'recording' as const,
    });
    const outcome = pending.then(
      (result) => result,
      (error: Error) => error.message,
    );
    await jest.runAllTimersAsync();
    // The speech request succeeded, so the take reaches OpenWhispr Cloud cleanup, whose failed
    // send is the only other thing sent; the person keeps the raw transcript.
    await expect(outcome).resolves.toMatchObject({
      text: 'um so we meet on tuesday',
      cleanupApplied: false,
    });
    expect(sends.length).toBeGreaterThan(0);
    expect(new Set(sends)).toEqual(new Set(['api.post']));

    const speech = providerRequests.find((r) =>
      new URL(r.url).pathname.endsWith('/transcriptions'),
    );
    expect(speech?.parameters).toMatchObject({ temperature: '0.2', response_format: 'json' });
  });

  it('Offline through the take owner, from capture to the saved winner, sends and classifies nothing', async () => {
    const snapshot = job('offline');
    let winner: unknown = null;
    const authority = {
      retainAudio: jest.fn(async () => 'file://take.wav'),
      registerContinuation: jest.fn(() => 1),
      bindProvider: jest.fn(),
      classifyCloud: jest.fn(() => 'pending'),
      classifyProvider: jest.fn(() => 'pending'),
      recordVerdict: jest.fn((_id: string, ordinal: number, verdict: { payload?: string }) => {
        winner = {
          ordinal,
          version: 'w1',
          silent: false,
          historyAcknowledged: false,
          payload: verdict.payload,
        };
        return ordinal;
      }),
      recordRecoveredSuccess: jest.fn(),
      readWinner: jest.fn(() => winner),
      beginVerifiedAudioErasure: jest.fn(async () => ({})),
      finishVerifiedAudioErasure: jest.fn(async () => true),
      copyAppInitial: jest.fn(async () => true),
      // Hands over what the saved winner holds, so the typed text can only be the recognizer's.
      claimAppDelivery: jest.fn(
        () => (JSON.parse((winner as { payload: string }).payload) as { text: string }).text,
      ),
    };
    const saveWinner = jest.fn(async () => {
      winner = { ...(winner as object), historyAcknowledged: true };
      return true;
    });
    const insert = jest.fn();

    const pending = processNativeAppTake({
      id: '1731000000000-take',
      context: {
        version: 1,
        source: 'app',
        route: {
          provider: snapshot.provider,
          inferenceRoute: snapshot.inferenceRoute,
          cleanupRoute: snapshot.cleanupRoute,
          cleanupUnavailable: snapshot.cleanupUnavailable,
        },
        tone: 'default',
        translationTarget: null,
        language: null,
        localModel: null,
        cleanupEnabled: true,
        usageIdentity: null,
      } as never,
      fileUri: 'file://take.wav',
      fileName: 'take.wav',
      authority: authority as never,
      analyze: async () => ({ noSpeechLikely: false }),
      process: (request) => transcribeAndCleanup({ ...snapshot, ...request }),
      saveWinner,
      onFailed: jest.fn(async () => {}),
      isCurrent: () => true,
      mayWrite: () => true,
      delivery: 'insert',
      insert,
    });
    await jest.runAllTimersAsync();
    await expect(pending).resolves.toBe('delivered');

    expect(sends).toEqual([]);
    expect(policyReads).toEqual([]);
    expect(authority.classifyCloud).not.toHaveBeenCalled();
    expect(authority.classifyProvider).not.toHaveBeenCalled();
    expect(authority.recordRecoveredSuccess).not.toHaveBeenCalled();
    expect(authority.recordVerdict).toHaveBeenCalledWith(
      '1731000000000-take',
      0,
      expect.objectContaining({
        kind: 'success',
        payload: expect.stringContaining('um so we meet on tuesday'),
      }),
    );
    expect(insert).toHaveBeenCalledWith('um so we meet on tuesday');
  });
});
