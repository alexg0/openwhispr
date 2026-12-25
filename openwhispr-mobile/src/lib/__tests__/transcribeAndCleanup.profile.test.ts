/**
 * Dictation profiles (OPEN-6): Automatic runs the online models and moves each stage that fails to
 * Offline's. No network falls back at once; a timeout, a 5xx, a 429 or a refused key falls back
 * after one retry; anything else keeps the raw text. Offline never makes a network request.
 */
import { TranscriptionService } from '@/services/transcription/TranscriptionService';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { ReasoningService } from '@/services/reasoning/ReasoningService';
import { snapshotNamedProfileJob, snapshotProfileJob } from '@/lib/inferenceRouting';
import { ProviderExecutionError } from '@/services/providers/ProviderExecution';
import { getLocalReasoningReadiness } from '@/lib/localReasoning';
import type { ReasoningRequest } from '@/types';
import { AppleLLM } from '@/lib/appleLLM';
import * as LocalCleanupModels from '@/services/reasoning/LocalCleanupModelService';
import { buildProviderPrompt } from '@/services/reasoning/buildProviderPrompt';
import { TONE_INSTRUCTIONS } from '@/services/agent/composerPrompt';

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
let mockCustomPrompt: string | undefined;
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => mockCustomPrompt,
}));

const mockTranscribe = TranscriptionService.transcribe as jest.Mock;
const mockReason = ReasoningService.processText as jest.Mock;
const mockReadiness = getLocalReasoningReadiness as jest.Mock;

const RAW = 'um so we should meet on tuesday uh at noon';
const CLEAN = 'We should meet on Tuesday at noon.';

function providerFailure(code: string, status?: number): ProviderExecutionError {
  return new ProviderExecutionError(code as never, 'failed', { status });
}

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

async function dictate(
  profileId: string,
  guarded = false,
  keyboardTone?: 'default' | 'formal' | 'raw',
): ReturnType<typeof transcribeAndCleanup> {
  mockConfig = {
    cleanupEnabled: true,
    inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
    dictationProfiles: { activeId: profileId, profiles: [] },
  };
  const job = engineJob(profileId);
  if (!job) throw new Error('profile job was not created');
  const pending = transcribeAndCleanup({
    ...job,
    audioUri: 'file://take.wav',
    requestContext: keyboardTone ? 'keyboard' : 'recording',
    ...(keyboardTone ? { keyboardTone } : {}),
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
  mockCustomPrompt = undefined;
  mockReadiness.mockResolvedValue({ status: 'ready', tokenCounting: true });
  jest.spyOn(AppleLLM, 'detectLanguageCodes').mockResolvedValue(['en']);
  jest.spyOn(AppleLLM, 'supportsLocale').mockResolvedValue(true);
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
    mockReason.mockRejectedValueOnce(providerFailure('PROVIDER_NETWORK_ERROR'));

    const result = await dictate('automatic');

    // Offline's default cleanup types the recognizer's text, so no second request runs.
    expect(mockReason).toHaveBeenCalledTimes(1);
    expect(result.text).toBe(RAW);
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
    mockReason.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);

    const result = await dictate('automatic');

    expect(mockReason).toHaveBeenCalledTimes(2);
    expect(result.text).toBe(RAW);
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

describe('Keyboard tone beside a profile', () => {
  const PROFILE_OUTPUT = 'We should meet Tuesday at noon.';

  it('applies the requested tone in one profile cleanup request despite a global custom prompt', async () => {
    mockCustomPrompt = 'Always write in pirate speak.';
    mockReason.mockResolvedValue({ text: PROFILE_OUTPUT, model: 'gpt-6-luna' });

    const result = await dictate('online', false, 'formal');

    expect(mockReason).toHaveBeenCalledTimes(1);
    const request = mockReason.mock.calls[0][0] as ReasoningRequest;
    const sent = buildProviderPrompt(request);
    expect(sent.systemPrompt).toBe('');
    expect(sent.text).toContain(TONE_INSTRUCTIONS.formal);
    expect(sent.text).toContain(RAW);
    expect(sent.text).not.toContain('pirate');
    expect(result.text).toBe(PROFILE_OUTPUT);
  });

  it('keeps the profile text, with no second hosted request, after Automatic fell back', async () => {
    mockReason.mockRejectedValueOnce(providerFailure('PROVIDER_NETWORK_ERROR'));

    const result = await dictate('automatic', false, 'formal');

    expect(mockReason).toHaveBeenCalledTimes(1);
    expect(result.text).toBe(RAW);
  });

  it('keeps the profile text when the default tone is picked', async () => {
    mockReason.mockResolvedValue({ text: PROFILE_OUTPUT, model: 'gpt-6-luna' });

    const result = await dictate('online', false, 'default');

    expect(mockReason).toHaveBeenCalledTimes(1);
    expect(buildProviderPrompt(mockReason.mock.calls[0][0] as ReasoningRequest).text).not.toContain(
      'Apply this tone',
    );
    expect(result.text).toBe(PROFILE_OUTPUT);
  });

  // Intent (OPEN-84): Cloud profile cleanup keeps its existing tone route.
  it('passes the selected tone to a single Cloud profile cleanup request', async () => {
    mockReason.mockResolvedValue({ text: PROFILE_OUTPUT, model: 'cloud' });
    mockConfig = {
      cleanupEnabled: true,
      inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
      dictationProfiles: { activeId: 'online', profiles: [] },
    };
    const job = engineJob('online')!;
    const pending = transcribeAndCleanup({
      ...job,
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
      audioUri: 'file://take.wav',
      requestContext: 'keyboard',
      keyboardTone: 'formal',
    });
    await jest.runAllTimersAsync();
    await pending;
    expect(mockReason).toHaveBeenCalledTimes(1);
    expect(mockReason.mock.calls[0][0]).toMatchObject({
      inferenceRoute: { mode: 'openwhispr' },
      tone: 'formal',
    });
  });

  it('skips cleanup entirely under the Raw tone', async () => {
    const result = await dictate('online', false, 'raw');

    expect(mockReason).not.toHaveBeenCalled();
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
    try {
      const result = await dictate('offline');

      expect(mockTranscribe.mock.calls[0][0]).toMatchObject({
        provider: 'local',
        localModel: 'parakeet-v3',
      });
      expect(mockReason).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.text).toBe(RAW);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('Apple cleanup and the default prompt', () => {
  const { DEFAULT_DICTATION_PROFILES, OUTPUT_PLACEHOLDER } =
    jest.requireActual('../dictationProfiles');
  const offline = DEFAULT_DICTATION_PROFILES.find((p: { id: string }) => p.id === 'offline');

  function savedOffline(cleanup: { prompt?: string }) {
    mockConfig = {
      cleanupEnabled: true,
      inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
      dictationProfiles: { activeId: 'mine', profiles: [] },
    };
    return snapshotNamedProfileJob({ ...offline, id: 'mine', builtIn: false, cleanup }, true)!;
  }

  async function run(job: NonNullable<ReturnType<typeof snapshotNamedProfileJob>>) {
    mockTranscribe.mockResolvedValue({ text: RAW, provider: 'local', duration: 1 });
    const pending = transcribeAndCleanup({
      ...job,
      audioUri: 'file://take.wav',
      requestContext: 'recording',
    });
    await jest.runAllTimersAsync();
    return pending;
  }

  it('runs a prompt the user wrote on Apple Intelligence and types its reply', async () => {
    const prompt = `Fix commas only.\n\n${OUTPUT_PLACEHOLDER}`;
    mockReason.mockResolvedValue({ text: 'Um, so we should meet on Tuesday.', model: 'apple' });

    const result = await run(savedOffline({ prompt }));

    expect(mockReason).toHaveBeenCalledTimes(1);
    const sent = mockReason.mock.calls[0][0] as { profile: { prompt: string } };
    expect(sent.profile.prompt).toContain('Fix commas only.');
    expect(mockReason.mock.calls[0][0]).toMatchObject({
      inferenceRoute: { mode: 'local', modelId: 'apple-fm' },
    });
    expect(result.text).toBe('Um, so we should meet on Tuesday.');
  });

  it('types the recognizer text for a saved Offline profile whose prompt was never set', async () => {
    const result = await run(savedOffline({}));

    expect(mockReason).not.toHaveBeenCalled();
    expect(result.text).toBe(RAW);
  });

  it('types the recognizer text for an unset prompt even when AI Models cleanup is already On-Device', async () => {
    mockReason.mockResolvedValue({ text: 'A model rewrote this.', model: 'apple' });
    const job = savedOffline({});
    mockConfig = {
      ...mockConfig,
      inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'local' } },
    };

    const result = await run(job);

    expect(mockReason).not.toHaveBeenCalled();
    expect(result.text).toBe(RAW);
  });

  it('types the recognizer text when Apple Intelligence is unavailable and Text Edit is installed', async () => {
    mockReadiness.mockResolvedValue({ status: 'unavailable', tokenCounting: false });
    const spy = jest.spyOn(LocalCleanupModels, 'resolveLocalCleanupChoice').mockResolvedValue({
      choice: { engine: 'openwhispr-gguf', modelId: 'text-edit' },
      appleReadiness: { status: 'unavailable' },
    } as never);
    try {
      mockConfig = {
        cleanupEnabled: true,
        inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
        dictationProfiles: { activeId: 'offline', profiles: [] },
      };
      const result = await run(snapshotNamedProfileJob(offline, true)!);

      expect(mockReason).not.toHaveBeenCalled();
      expect(result.text).toBe(RAW);
    } finally {
      spy.mockRestore();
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

  it('runs no cleanup for a profile that keeps the speech setting and turns cleanup off', async () => {
    mockConfig = {
      cleanupEnabled: true,
      inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
      dictationProfiles: {
        activeId: 'quiet',
        profiles: [
          {
            id: 'quiet',
            name: 'Quiet',
            speech: { kind: 'settings' },
            text: { kind: 'none' },
            cleanup: {},
          },
        ],
      },
    };

    const job = snapshotProfileJob(true);
    expect(job).toMatchObject({ cleanupEnabled: false });
    const pending = transcribeAndCleanup({ ...job!, audioUri: 'file://take.wav' });
    await jest.runAllTimersAsync();
    expect((await pending).text).toBe(RAW);
    expect(mockReason).not.toHaveBeenCalled();
  });
});
