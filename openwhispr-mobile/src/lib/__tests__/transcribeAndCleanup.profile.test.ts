/**
 * Dictation profiles (OPEN-6): Automatic runs the online models and moves each stage that fails to
 * Offline's. No network falls back at once; a timeout, a 5xx, a 429 or a refused key falls back
 * after one retry; anything else keeps the raw text. Offline never makes a network request.
 */
import { TranscriptionService } from '@/services/transcription/TranscriptionService';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { ReasoningService } from '@/services/reasoning/ReasoningService';
import { snapshotProfileJob } from '@/lib/inferenceRouting';
import { ProviderExecutionError } from '@/services/providers/ProviderExecution';
import { getLocalReasoningReadiness } from '@/lib/localReasoning';

let mockConfig: Record<string, unknown> = {};

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  TranscriptionService: {
    transcribe: jest.fn(),
    transcribeWithCloudCleanup: jest.fn(),
    canAttemptFusedCloudCleanup: jest.fn(() => true),
    requestNeedsChunking: jest.fn(async () => false),
    isFusedCleanupUnavailableError: jest.fn(() => false),
  },
  isLocalModelMissingError: jest.fn(() => false),
}));
jest.mock('@/services/reasoning/ReasoningService', () => ({
  ReasoningService: { processText: jest.fn() },
}));
jest.mock('@/lib/localReasoning', () => ({
  ...jest.requireActual('@/lib/localReasoning'),
  getLocalReasoningReadiness: jest.fn(),
  countLocalReasoningTokens: jest.fn(async () => null),
}));
jest.mock('@/lib/permissions', () => ({ isNoSpeechError: jest.fn(() => false) }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'u', isAnonymous: false } }) },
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

const mockTranscribe = TranscriptionService.transcribe as jest.Mock;
const mockReason = ReasoningService.processText as jest.Mock;
const mockReadiness = getLocalReasoningReadiness as jest.Mock;

const RAW = 'um so we should meet on tuesday uh at noon';
const CLEAN = 'We should meet on Tuesday at noon.';

function providerFailure(code: string, status?: number): ProviderExecutionError {
  return new ProviderExecutionError(code as never, 'failed', { status });
}

async function dictate(
  profileId: string,
  guarded = false,
): ReturnType<typeof transcribeAndCleanup> {
  mockConfig = {
    cleanupEnabled: true,
    inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
    dictationProfiles: { activeId: profileId, profiles: [] },
  };
  const job = snapshotProfileJob(true);
  if (!job) throw new Error('profile job was not created');
  const pending = transcribeAndCleanup({
    ...job,
    audioUri: 'file://take.wav',
    requestContext: 'recording',
    ...(guarded ? { guardedTake: { takeId: 't1', attempt: 0, usageIdentity: null } } : {}),
  });
  const settled = pending.catch(() => undefined);
  await jest.runAllTimersAsync();
  await settled;
  return pending;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockReadiness.mockResolvedValue({ status: 'ready', tokenCounting: true });
  mockTranscribe.mockResolvedValue({ text: RAW, provider: 'byok', duration: 1 });
});

afterEach(() => jest.useRealTimers());

describe('Automatic cleanup stage', () => {
  it('uses the online prompt and model while the network works', async () => {
    mockReason.mockResolvedValue({ text: CLEAN, model: 'gpt-6-luna' });

    const result = await dictate('automatic');

    expect(result.text).toBe(CLEAN);
    expect(mockReason).toHaveBeenCalledTimes(1);
    const sent = mockReason.mock.calls[0][0] as { profile: { reasoningEffort: string } };
    expect(sent.profile.reasoningEffort).toBe('none');
    expect(result.transcription.run?.fallbacks).toBeUndefined();
  });

  it('falls back at once, with no retry, when there is no network', async () => {
    mockReason
      .mockRejectedValueOnce(providerFailure('PROVIDER_NETWORK_ERROR'))
      .mockResolvedValueOnce({ text: CLEAN, model: 'apple' });

    const result = await dictate('automatic');

    expect(mockReason).toHaveBeenCalledTimes(2);
    expect(mockReason.mock.calls[1][0]).toMatchObject({
      inferenceRoute: { mode: 'local', modelId: 'apple-fm' },
    });
    expect(result.text).toBe(CLEAN);
    expect(result.transcription.run?.fallbacks).toEqual([
      { stage: 'cleanup', reason: 'Used Offline cleanup because no network.' },
    ]);
  });

  it.each([
    ['a 503', providerFailure('PROVIDER_UNAVAILABLE', 503), 'the online model was unavailable'],
    ['a 429', providerFailure('PROVIDER_RATE_LIMITED', 429), 'the online model was rate limited'],
    ['a refused key', providerFailure('INVALID_CREDENTIAL', 401), 'the online key was refused'],
    [
      'a timeout',
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
      'the online model timed out',
    ],
  ])('retries once on %s and then falls back', async (_name, failure, because) => {
    mockReason
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ text: CLEAN, model: 'apple' });

    const result = await dictate('automatic');

    expect(mockReason).toHaveBeenCalledTimes(3);
    expect(result.text).toBe(CLEAN);
    expect(result.transcription.run?.fallbacks).toEqual([
      { stage: 'cleanup', reason: `Used Offline cleanup because ${because}.` },
    ]);
  });

  it('keeps the raw text, without falling back, when the provider refuses the request itself', async () => {
    mockReason.mockRejectedValue(providerFailure('PROVIDER_REQUEST_REFUSED', 400));

    const result = await dictate('automatic');

    expect(mockReason).toHaveBeenCalledTimes(1);
    expect(result.text).toBe(RAW);
  });
});

describe('Automatic speech stage', () => {
  it('falls back to the Offline speech model at once when there is no network', async () => {
    mockTranscribe
      .mockRejectedValueOnce(providerFailure('PROVIDER_NETWORK_ERROR'))
      .mockResolvedValueOnce({ text: RAW, provider: 'local', duration: 1 });
    mockReason.mockResolvedValue({ text: CLEAN, model: 'gpt-6-luna' });

    const result = await dictate('automatic');

    expect(mockTranscribe).toHaveBeenCalledTimes(2);
    expect(mockTranscribe.mock.calls[1][0]).toMatchObject({
      provider: 'local',
      localModel: 'parakeet-v3',
    });
    expect(result.transcription.run?.fallbacks).toEqual([
      { stage: 'transcription', reason: 'Used Offline speech because no network.' },
    ]);
  });

  it('leaves the move to Offline to the take owner when the take is guarded', async () => {
    mockTranscribe.mockRejectedValue(providerFailure('PROVIDER_NETWORK_ERROR'));

    await expect(dictate('automatic', true)).rejects.toMatchObject({
      code: 'PROVIDER_NETWORK_ERROR',
    });
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
  });

  it('does not fall back on a failure Offline cannot answer', async () => {
    mockTranscribe.mockRejectedValue(providerFailure('PROVIDER_REQUEST_REFUSED', 400));

    await expect(dictate('automatic')).rejects.toBeInstanceOf(ProviderExecutionError);
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
  });
});

describe('Offline profile', () => {
  it('makes no network request: speech and cleanup stay on this phone', async () => {
    const fetchSpy = jest.fn(() => {
      throw new Error('Offline must not touch the network');
    });
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as never;
    mockTranscribe.mockResolvedValue({ text: RAW, provider: 'local', duration: 1 });
    mockReason.mockResolvedValue({ text: CLEAN, model: 'apple' });
    try {
      const result = await dictate('offline');

      expect(mockTranscribe.mock.calls[0][0]).toMatchObject({
        provider: 'local',
        localModel: 'parakeet-v3',
      });
      expect(mockReason.mock.calls[0][0]).toMatchObject({
        inferenceRoute: { mode: 'local', modelId: 'apple-fm' },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.text).toBe(CLEAN);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('A profile that names its own stages', () => {
  it('resolves Offline even when the AI Models dictation selection is unusable', () => {
    mockConfig = {
      cleanupEnabled: true,
      inference: {
        dictation: { mode: 'providers', providerId: 'openai', modelId: '' },
        cleanup: { mode: 'openwhispr' },
      },
      dictationProfiles: { activeId: 'offline', profiles: [] },
    };

    const job = snapshotProfileJob(true);

    expect(job).toMatchObject({ provider: 'local', localModel: 'parakeet-v3' });
  });
});
