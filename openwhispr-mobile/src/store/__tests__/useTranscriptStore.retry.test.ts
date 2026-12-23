import { Platform } from 'react-native';

const mockRetryNativeKeyboardTake = jest.fn();
jest.mock('@/lib/retryNativeKeyboardTake', () => ({
  retryNativeKeyboardTake: (...args: unknown[]) => mockRetryNativeKeyboardTake(...args),
}));
jest.mock('../../../modules/background-uploader/src', () => ({
  BackgroundUploader: { listProviderRecoveryJobIds: () => [] },
}));
const mockListPendingProviderRecoveryJobs = jest.fn((): unknown[] => []);
const mockClearKeyboardProviderRecovery = jest.fn();
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  ...jest.requireActual('@/lib/keyboardInferenceRoute'),
  listPendingProviderRecoveryJobs: mockListPendingProviderRecoveryJobs,
  clearKeyboardProviderRecovery: mockClearKeyboardProviderRecovery,
}));
const mockTakeReadWinner = jest.fn();
const mockTakeClear = jest.fn();
const mockTakeCancel = jest.fn();
const mockErasePendingAudio = jest.fn(async (): Promise<string[]> => []);
const mockEraseCoveredDirectOutbox = jest.fn();
jest.mock('@/lib/erasePendingVerifiedAudio', () => ({
  erasePendingVerifiedAudio: () => mockErasePendingAudio(),
}));
jest.mock('@/lib/eraseVerifiedDirectOutbox', () => ({
  eraseVerifiedDirectOutbox: () => mockEraseCoveredDirectOutbox(),
}));
const mockAppGroupGetItem = jest.fn((_key: string): string | null => null);
const mockAppGroupRemoveItem = jest.fn();
const mockTranslationSnapshot = jest.fn((_jobId: string): string | null => null);
const mockClearKeyboardDirectOutbox = jest.fn(async () => undefined);
jest.mock('@/lib/keyboardTranslationSync', () => ({
  readKeyboardTranslationSnapshot: (jobId: string) => mockTranslationSnapshot(jobId),
}));
jest.mock('@/lib/keyboardDirectOutbox', () => ({
  clearKeyboardDirectOutbox: () => mockClearKeyboardDirectOutbox(),
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: mockAppGroupGetItem,
    removeItem: mockAppGroupRemoveItem,
    takeAuthority: {
      listLive: () => [],
      listBlocked: () => [],
      readWinner: mockTakeReadWinner,
      clear: mockTakeClear,
      cancel: mockTakeCancel,
      dropLegacy: jest.fn(),
      erasePendingAudio: mockErasePendingAudio,
      eraseCoveredDirectOutbox: mockEraseCoveredDirectOutbox,
    },
  },
  APP_GROUP_KEYS: {
    KEYBOARD_RECORDING_JOB_ID: 'keyboard_recording_job_id',
    KEYBOARD_RECORDING_ACTIVE: 'keyboard_recording_active',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT: 'keyboard_orphaned_raw_transcript',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID: 'keyboard_orphaned_raw_transcript_job_id',
    KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID: 'keyboard_orphaned_transcript_cleaned_job_id',
  },
}));
const mockSaveTranscripts = jest.fn();
const mockGetTranscripts = jest.fn();
const mockClearTranscripts = jest.fn();
const mockTranscribeAndCleanup = jest.fn();
const mockAudioToolsCleanup = jest.fn();
const mockLoadKeptTakeAudio = jest.fn((): unknown[] => []);
const mockSaveKeptTakeAudio = jest.fn();
const mockTranscodeToWav = jest.fn();
const mockRetainTranscriptAudio = jest.fn();
const mockTranscriptAudioExists = jest.fn();
const mockDeleteManagedTranscriptAudio = jest.fn();
const mockGarbageCollectTranscriptAudio = jest.fn();
const mockIsManagedTranscriptAudioUri = jest.fn();
const mockIsWavAudioFile = jest.fn();
const mockLogTranscriptionCompleted = jest.fn();
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
const mockProcessingModeState = { activeMode: 'cloud' as 'cloud' | 'private' | 'providers' };
const mockSnapshotTranscriptionJob = jest.fn();
jest.mock('@/lib/inferenceRouting', () => ({
  ...jest.requireActual('@/lib/inferenceRouting'),
  snapshotTranscriptionJob: (scope: string): unknown => mockSnapshotTranscriptionJob(scope),
}));

jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    getTranscripts: mockGetTranscripts,
    saveTranscripts: mockSaveTranscripts,
    clearTranscripts: mockClearTranscripts,
    loadKeptTakeAudio: (): unknown[] => mockLoadKeptTakeAudio(),
    saveKeptTakeAudio: (entries: unknown[]) => mockSaveKeptTakeAudio(entries),
  },
}));

jest.mock('@/lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: mockTranscribeAndCleanup,
}));

const mockConfigState = {
  config: { preferredLanguage: 'en' } as {
    preferredLanguage: string;
    dictationLanguages?: string[];
  },
};
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => mockConfigState, subscribe: () => () => {} },
}));

jest.mock('@/lib/transcriptAudio', () => ({
  __esModule: true,
  retainTranscriptAudio: mockRetainTranscriptAudio,
  plannedTranscriptAudioUri: (_source: string, input: { transcriptId: string }) =>
    `file://docs/transcript-audio/${input.transcriptId}.m4a`,
  extensionForAudio: () => 'm4a',
  transcriptAudioExists: mockTranscriptAudioExists,
  deleteManagedTranscriptAudio: mockDeleteManagedTranscriptAudio,
  garbageCollectTranscriptAudio: mockGarbageCollectTranscriptAudio,
  isManagedTranscriptAudioUri: mockIsManagedTranscriptAudioUri,
  isWavAudioFile: mockIsWavAudioFile,
  RETAINED_AUDIO_MAX_AGE_MS: TWO_DAYS_MS,
}));

jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: {
    getState: () => mockProcessingModeState,
  },
}));

jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: null, isInitialized: true }) },
}));

jest.mock('@/lib/appsflyer', () => ({
  logTranscriptionCompleted: mockLogTranscriptionCompleted,
}));

jest.mock('../../../modules/audio-tools/src', () => ({
  AudioTools: {
    isAvailable: jest.fn(() => true),
    transcodeToWav: mockTranscodeToWav,
    cleanup: mockAudioToolsCleanup,
  },
}));

import type { Transcript } from '@/types';
import { withActiveProviderJob } from '@/lib/providerJobActivity';
import { useHandoffStore } from '@/store/useHandoffStore';

const { useTranscriptStore } =
  require('../useTranscriptStore') as typeof import('../useTranscriptStore');

const failedTranscript = (overrides: Partial<Transcript> = {}): Transcript => ({
  id: 't1',
  text: '',
  createdAt: 100,
  updatedAt: 100,
  audioUrl: 'file://docs/transcript-audio/t1.m4a',
  audioFileName: 'clip.m4a',
  audioMimeType: 'audio/m4a',
  provider: 'cloud',
  status: 'failed',
  errorMessage: 'network down',
  requestContext: 'keyboard',
  keyboardTone: 'formal',
  jobId: 'job-1',
  retryCount: 0,
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadKeptTakeAudio.mockReturnValue([]);
  // The index is a persisted list: what one write stores, the next read returns.
  mockSaveKeptTakeAudio.mockImplementation((entries: unknown[]) =>
    mockLoadKeptTakeAudio.mockReturnValue(entries),
  );
  mockListPendingProviderRecoveryJobs.mockReturnValue([]);
  mockAppGroupGetItem.mockReturnValue(null);
  mockTranslationSnapshot.mockReturnValue(null);
  mockProcessingModeState.activeMode = 'cloud';
  mockTranscribeAndCleanup.mockResolvedValue({
    text: 'clean transcript',
    originalText: 'raw transcript',
    transcription: { text: 'raw transcript', duration: 3, provider: 'cloud' },
    cleanupApplied: true,
    fusedCleanup: false,
  });
  mockTranscodeToWav.mockResolvedValue({ uri: 'file://tmp/retry.wav', durationMs: 3000 });
  mockAudioToolsCleanup.mockResolvedValue(undefined);
  mockRetainTranscriptAudio.mockImplementation(
    (_sourceUri, input: { transcriptId: string }) =>
      `file://docs/transcript-audio/${input.transcriptId}.m4a`,
  );
  mockTranscriptAudioExists.mockResolvedValue(true);
  mockDeleteManagedTranscriptAudio.mockResolvedValue(undefined);
  mockGarbageCollectTranscriptAudio.mockResolvedValue(undefined);
  mockIsManagedTranscriptAudioUri.mockImplementation((uri?: string) =>
    uri?.startsWith('file://docs/transcript-audio/'),
  );
  mockIsWavAudioFile.mockReturnValue(false);
  mockSaveTranscripts.mockResolvedValue(undefined);
  mockClearTranscripts.mockResolvedValue(undefined);
  mockGetTranscripts.mockResolvedValue([]);
  useTranscriptStore.setState({
    transcripts: [],
    currentTranscript: null,
    isLoading: false,
    isLoaded: true,
    error: null,
  });
});

describe('useTranscriptStore retry support', () => {
  it('adds a failed transcript with retained audio metadata', async () => {
    await useTranscriptStore.getState().addFailedTranscript({
      id: 't1',
      audioUrl: 'file://tmp/source.m4a',
      audioFileName: 'source.m4a',
      audioMimeType: 'audio/m4a',
      provider: 'cloud',
      requestContext: 'keyboard',
      keyboardTone: 'formal',
      jobId: 'job-1',
      errorMessage: 'network down',
    });

    expect(mockRetainTranscriptAudio).toHaveBeenCalledWith('file://tmp/source.m4a', {
      transcriptId: 't1',
      audioFileName: 'source.m4a',
      audioMimeType: 'audio/m4a',
    });
    expect(useTranscriptStore.getState().transcripts).toEqual([
      expect.objectContaining({
        id: 't1',
        status: 'failed',
        errorMessage: 'network down',
        requestContext: 'keyboard',
        audioUrl: 'file://docs/transcript-audio/t1.m4a',
      }),
    ]);
  });

  it('stops an outbox import if its owner changes while audio is copied', async () => {
    let current = true;
    mockRetainTranscriptAudio.mockImplementationOnce(async () => {
      current = false;
      return 'file://docs/transcript-audio/t1.m4a';
    });
    await useTranscriptStore
      .getState()
      .addFailedTranscript(
        { id: 't1', audioUrl: 'file://group/t1.m4a', provider: 'cloud', errorMessage: 'offline' },
        { mayWrite: () => current, keepSourceAudio: true },
      );
    expect(mockRetainTranscriptAudio).toHaveBeenCalledWith(
      'file://group/t1.m4a',
      expect.objectContaining({ keepSource: true }),
    );
    expect(mockSaveTranscripts).not.toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  it('keeps a guarded failed take on its native audio and never retries it through legacy upload', async () => {
    await useTranscriptStore.getState().addFailedTranscript({
      id: 'take-42',
      jobId: 'take-42',
      audioUrl: 'file:///app-group/take-42.m4a',
      provider: 'cloud',
      requestContext: 'keyboard',
      errorMessage: 'offline',
      takeTracked: true,
    });
    const row = useTranscriptStore.getState().transcripts.find((item) => item.id === 'take-42');
    expect(row).toMatchObject({ takeTracked: true, audioUrl: 'file:///app-group/take-42.m4a' });
    expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
    mockRetryNativeKeyboardTake.mockResolvedValueOnce('waiting');
    await expect(useTranscriptStore.getState().retryTranscript('take-42')).rejects.toThrow(
      'earlier attempt',
    );
    expect(mockRetryNativeKeyboardTake).toHaveBeenCalledWith(expect.objectContaining({ row }));
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('returns the History winner after a guarded retry saves it', async () => {
    const original = failedTranscript({ takeTracked: true });
    useTranscriptStore.setState({ transcripts: [original] });
    mockRetryNativeKeyboardTake.mockImplementationOnce(async () => {
      useTranscriptStore.setState({
        transcripts: [
          {
            ...original,
            text: 'Finished transcript',
            originalText: 'finished transcript',
            status: 'completed',
          },
        ],
      });
      return 'saved';
    });
    const result = await useTranscriptStore.getState().retryTranscript('t1');
    expect(result.text).toBe('Finished transcript');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('removes the failed row only after native settlement confirms silence', async () => {
    const failed = failedTranscript({ takeTracked: true });
    useTranscriptStore.setState({ transcripts: [failed], currentTranscript: failed });
    mockRetryNativeKeyboardTake.mockResolvedValueOnce('silent');
    mockTakeReadWinner.mockReturnValueOnce({ silent: true });
    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow('No speech');
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(useTranscriptStore.getState().currentTranscript).toBeNull();
    expect(mockSaveTranscripts).toHaveBeenCalledWith([]);
  });

  it('keeps the failed row when the native silent winner is no longer available', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript({ takeTracked: true })] });
    mockRetryNativeKeyboardTake.mockResolvedValueOnce('silent');
    mockTakeReadWinner.mockReturnValueOnce(null);
    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
      'no longer available',
    );
    expect(useTranscriptStore.getState().transcripts).toHaveLength(1);
    expect(mockSaveTranscripts).not.toHaveBeenCalled();
  });

  it('retries a failed transcript and updates the same row on success', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });

    const updated = await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        audioUri: 'file://docs/transcript-audio/t1.m4a',
        provider: 'cloud',
        requestContext: 'keyboard',
        purpose: 'dictation',
        keyboardTone: 'formal',
        language: 'en',
      }),
      expect.anything(),
    );
    expect(updated).toEqual(
      expect.objectContaining({
        id: 't1',
        text: 'clean transcript',
        originalText: 'raw transcript',
        status: 'completed',
        errorMessage: undefined,
        retryCount: 1,
      }),
    );
    expect(useTranscriptStore.getState().transcripts).toHaveLength(1);
    expect(mockLogTranscriptionCompleted).toHaveBeenCalledWith({
      source: 'keyboard',
      provider: 'cloud',
    });
  });

  it('keeps the translation target on a failed keyboard row', async () => {
    await useTranscriptStore.getState().addFailedTranscript({
      id: 't1',
      audioUrl: 'file://tmp/source.m4a',
      provider: 'cloud',
      requestContext: 'keyboard',
      translationTarget: 'es',
      errorMessage: 'network down',
    });

    const [row] = useTranscriptStore.getState().transcripts;
    expect(row.translationTarget).toBe('es');
    // Nothing was translated yet.
    expect(row.translatedTo).toBeUndefined();
  });

  it('retries a keyboard row into its translation target and records what was translated', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript({ translationTarget: 'es' })] });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'Hola.',
      originalText: 'raw transcript',
      transcription: { text: 'Hola.', duration: 3, provider: 'cloud', translatedTo: 'es' },
      cleanupApplied: true,
      fusedCleanup: false,
      translatedTo: 'es',
    });

    const updated = await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ translationTarget: 'es' }),
      expect.anything(),
    );
    expect(updated).toEqual(
      expect.objectContaining({
        text: 'Hola.',
        originalText: 'raw transcript',
        translatedTo: 'es',
        translationTarget: undefined,
      }),
    );
  });

  it('drops translatedTo when the retry types the text untranslated', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript({ translationTarget: 'es' })] });

    const updated = await useTranscriptStore.getState().retryTranscript('t1');

    expect(updated.translatedTo).toBeUndefined();
  });

  it('sends no translation target when retrying an in-app recording', async () => {
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ requestContext: 'recording', translationTarget: 'es' })],
    });

    await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ translationTarget: undefined }),
      expect.anything(),
    );
  });

  it('releases the retained audio when a retry succeeds', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });

    const updated = await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
    expect(updated.audioUrl).toBeUndefined();
    expect(useTranscriptStore.getState().transcripts[0].audioUrl).toBeUndefined();
  });

  it('does not release the retained audio when a retry fails', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('still offline'));

    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
      'still offline',
    );

    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts[0].audioUrl).toBe(
      'file://docs/transcript-audio/t1.m4a',
    );
    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });

  it('drops the audio when a failed row is upgraded via addTranscript', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });

    await useTranscriptStore.getState().addTranscript({
      id: 't1',
      text: 'recovered transcript',
      provider: 'cloud',
      audioUrl: 'file://docs/transcript-audio/t1.m4a',
      requestContext: 'keyboard',
    });

    expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
    const [row] = useTranscriptStore.getState().transcripts;
    expect(row).toEqual(
      expect.objectContaining({ id: 't1', status: 'completed', audioUrl: undefined }),
    );
  });

  it('keeps the row failed with a friendly message when retry throws', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      new Error('Error Domain=NSURLErrorDomain Code=-1009 "offline"'),
    );

    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
      'NSURLErrorDomain',
    );

    expect(useTranscriptStore.getState().transcripts[0]).toEqual(
      expect.objectContaining({
        status: 'failed',
        errorMessage: 'No internet connection. Check your connection and try again.',
        retryCount: 1,
      }),
    );
  });

  it('updates the row when retained audio is missing', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    mockTranscriptAudioExists.mockResolvedValueOnce(false);

    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
      'Audio file not found',
    );

    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts[0]).toEqual(
      expect.objectContaining({
        status: 'failed',
        errorMessage: 'Audio file not found',
        retryCount: 1,
      }),
    );
  });

  // Approved scope: a second dictation language leaves uploads and meetings as they were.
  it('retries an upload with the preferred language after a second one is picked', async () => {
    mockConfigState.config = { dictationLanguages: ['ru', 'en'], preferredLanguage: 'ru' };
    useTranscriptStore.setState({ transcripts: [failedTranscript({ requestContext: 'file' })] });

    await useTranscriptStore.getState().retryTranscript('t1');
    mockConfigState.config = { preferredLanguage: 'en' };

    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ requestContext: 'file', language: 'ru' }),
      expect.anything(),
    );
  });

  it('transcodes compressed audio before local retry and cleans up the temp wav', async () => {
    mockProcessingModeState.activeMode = 'private';
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ requestContext: 'file', provider: 'local' })],
    });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'clean transcript',
      originalText: 'raw transcript',
      transcription: { text: 'raw transcript', duration: 3, provider: 'local' },
      cleanupApplied: true,
      fusedCleanup: false,
    });

    await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockTranscodeToWav).toHaveBeenCalledWith('file://docs/transcript-audio/t1.m4a');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        audioUri: 'file://tmp/retry.wav',
        fileName: 't1-retry.wav',
        mimeType: 'audio/wav',
        provider: 'local',
        requestContext: 'file',
        purpose: 'upload',
      }),
      expect.anything(),
    );
    expect(mockAudioToolsCleanup).toHaveBeenCalledWith(['file://tmp/retry.wav']);
    expect(mockLogTranscriptionCompleted).toHaveBeenCalledWith({
      source: 'file',
      provider: 'local',
    });
  });
});

describe('useTranscriptStore first-pass AppsFlyer events', () => {
  it.each([
    { source: 'keyboard' as const, provider: 'cloud' as const },
    { source: 'recording' as const, provider: 'local' as const },
    { source: 'file' as const, provider: 'cloud' as const },
  ])(
    'logs a persisted $source transcription completed by $provider',
    async ({ source, provider }) => {
      await useTranscriptStore.getState().addTranscript({
        id: `${source}-${provider}`,
        text: 'accepted transcript',
        provider,
        requestContext: source,
      });

      expect(mockSaveTranscripts).toHaveBeenCalledTimes(1);
      expect(mockLogTranscriptionCompleted).toHaveBeenCalledWith({ source, provider });
    },
  );

  it('does not log an empty completed transcript or a persisted failed transcript', async () => {
    await useTranscriptStore.getState().addTranscript({
      id: 'empty',
      text: '   ',
      provider: 'local',
      requestContext: 'recording',
    });
    await useTranscriptStore.getState().addFailedTranscript({
      id: 'failed',
      audioUrl: 'file://tmp/source.m4a',
      provider: 'cloud',
      requestContext: 'file',
      errorMessage: 'cancelled',
    });

    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });

  it('does not log when completed transcript persistence fails', async () => {
    mockSaveTranscripts.mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(
      useTranscriptStore.getState().addTranscript({
        id: 'not-persisted',
        text: 'accepted transcript',
        provider: 'cloud',
        requestContext: 'recording',
      }),
    ).rejects.toThrow('storage unavailable');

    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });

  it('does not log an empty successful retry', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: '   ',
      originalText: '',
      transcription: { text: '', duration: 0, provider: 'cloud' },
      cleanupApplied: false,
      fusedCleanup: false,
    });

    await useTranscriptStore.getState().retryTranscript('t1');

    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });
});

describe('useTranscriptStore audio retention on load', () => {
  it('expires retained audio for a failed row past the retention window', async () => {
    const stale = failedTranscript({
      id: 'stale',
      updatedAt: Date.now() - TWO_DAYS_MS - 1000,
    });
    mockGetTranscripts.mockResolvedValueOnce([stale]);

    await useTranscriptStore.getState().loadTranscripts();

    const [row] = useTranscriptStore.getState().transcripts;
    expect(row).toEqual(
      expect.objectContaining({ id: 'stale', status: 'failed', audioUrl: undefined }),
    );
    expect(mockSaveTranscripts).toHaveBeenCalled();
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });

  it('keeps recent failed audio without an unguarded iOS sweep', async () => {
    const recent = failedTranscript({ id: 'recent', updatedAt: Date.now() });
    mockGetTranscripts.mockResolvedValueOnce([recent]);

    await useTranscriptStore.getState().loadTranscripts();

    const [row] = useTranscriptStore.getState().transcripts;
    expect(row.audioUrl).toBe('file://docs/transcript-audio/t1.m4a');
    expect(mockSaveTranscripts).not.toHaveBeenCalled();
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });

  it('does not sweep iOS audio from a completed row alone', async () => {
    const completed = failedTranscript({
      id: 'done',
      status: 'completed',
      audioUrl: undefined,
    });
    mockGetTranscripts.mockResolvedValueOnce([completed]);

    await useTranscriptStore.getState().loadTranscripts();

    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });
});

describe('BYOK retry destination', () => {
  const route = {
    mode: 'providers',
    scope: 'dictation',
    providerId: 'groq',
    modelId: 'whisper-large-v3-turbo',
    endpoint: 'https://api.groq.com/openai/v1',
    credentialRef: 'provider.groq',
  } as const;
  it('keeps the original provider route when current mode is Cloud', async () => {
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ provider: 'byok', inferenceRoute: route })],
    });
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'byok', inferenceRoute: route }),
      expect.anything(),
    );
  });
  it('refuses a BYOK retry without its original route', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript({ provider: 'byok' })] });
    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
      'original provider',
    );
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });
});

it('retains the cleanup route on failed rows and passes it unchanged to retry', async () => {
  const cleanupRoute = { mode: 'openwhispr' as const, scope: 'cleanup' as const };
  await useTranscriptStore.getState().addFailedTranscript({
    id: 'stage-retry',
    errorMessage: 'failed',
    audioUrl: 'file://docs/transcript-audio/stage-retry.m4a',
    provider: 'cloud',
    cleanupRoute,
  });
  await useTranscriptStore.getState().retryTranscript('stage-retry');
  expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
    expect.objectContaining({ cleanupRoute }),
    expect.anything(),
  );
});

// Rows saved before dictation stopped taking the voice assistant's route still carry it.
it('retries a row that still carries a voice assistant route without it', async () => {
  useTranscriptStore.setState({
    transcripts: [
      failedTranscript({
        cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
        agentRoute: { mode: 'local', scope: 'agent' },
        agentUnavailable: 'Agent unavailable.',
      } as Partial<Transcript>),
    ],
  });
  await useTranscriptStore.getState().retryTranscript('t1');
  const request = mockTranscribeAndCleanup.mock.calls[0][0] as Record<string, unknown>;
  expect(request).not.toHaveProperty('agentRoute');
  expect(request).not.toHaveProperty('agentUnavailable');
});

it('retries a Cloud recording on-device after switching to private mode', async () => {
  mockProcessingModeState.activeMode = 'private';
  useTranscriptStore.setState({
    transcripts: [failedTranscript({ cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } })],
  });
  await useTranscriptStore.getState().retryTranscript('t1');
  expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'local',
      cleanupRoute: { mode: 'local', scope: 'cleanup' },
    }),
    expect.anything(),
  );
});

// Local Mode keeps dictation on this phone, but an upload follows what is chosen for uploads.
it('retries an upload in Local Mode on the route chosen for uploads', async () => {
  mockProcessingModeState.activeMode = 'private';
  mockSnapshotTranscriptionJob.mockReturnValueOnce({
    provider: 'cloud',
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
  useTranscriptStore.setState({
    transcripts: [failedTranscript({ provider: 'local', requestContext: 'file' })],
  });
  await useTranscriptStore.getState().retryTranscript('t1');
  expect(mockSnapshotTranscriptionJob).toHaveBeenCalledWith('upload');
  expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
    expect.objectContaining({ provider: 'cloud' }),
    expect.anything(),
  );
});

it('retries an On-Device recording on Cloud after switching to Cloud', async () => {
  useTranscriptStore.setState({
    transcripts: [
      failedTranscript({ provider: 'local', cleanupRoute: { mode: 'local', scope: 'cleanup' } }),
    ],
  });
  await useTranscriptStore.getState().retryTranscript('t1');
  expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    }),
    expect.anything(),
  );
});

describe('retries a local keyboard row on the device', () => {
  const localKeyboardRow = (): Transcript =>
    failedTranscript({
      provider: 'local',
      localOnly: true,
      audioUrl: 'file://docs/transcript-audio/t1.wav',
      audioFileName: 'job-1.wav',
      audioMimeType: 'audio/wav',
    });

  it.each(['cloud', 'providers', 'private'] as const)(
    'stays On-Device in %s mode',
    async (mode) => {
      mockProcessingModeState.activeMode = mode;
      mockIsWavAudioFile.mockReturnValue(true);
      mockTranscribeAndCleanup.mockResolvedValueOnce({
        text: 'raw transcript',
        originalText: 'raw transcript',
        transcription: { text: 'raw transcript', duration: 3, provider: 'local' },
        cleanupApplied: false,
        fusedCleanup: false,
      });
      useTranscriptStore.setState({ transcripts: [localKeyboardRow()] });
      await useTranscriptStore.getState().retryTranscript('t1');
      expect(mockSnapshotTranscriptionJob).not.toHaveBeenCalled();
      expect(mockTranscribeAndCleanup).toHaveBeenCalledTimes(1);
      expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'local',
          inferenceRoute: undefined,
          cleanupRoute: { mode: 'local', scope: 'cleanup' },
        }),
        expect.anything(),
      );
    },
  );

  it('sends no translation target, even when the row carries one', async () => {
    mockProcessingModeState.activeMode = 'private';
    mockIsWavAudioFile.mockReturnValue(true);
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'raw transcript',
      originalText: 'raw transcript',
      transcription: { text: 'raw transcript', duration: 3, provider: 'local' },
      cleanupApplied: false,
      fusedCleanup: false,
    });
    useTranscriptStore.setState({
      transcripts: [{ ...localKeyboardRow(), translationTarget: 'es' }],
    });
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'local', translationTarget: undefined }),
      expect.anything(),
    );
  });

  it('fails rather than uploading when the local model is gone', async () => {
    mockProcessingModeState.activeMode = 'cloud';
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      new Error('Local transcription is not available. Please download a model.'),
    );
    useTranscriptStore.setState({ transcripts: [localKeyboardRow()] });
    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow();
    expect(mockTranscribeAndCleanup).toHaveBeenCalledTimes(1);
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'local' }),
      expect.anything(),
    );
    expect(useTranscriptStore.getState().transcripts[0]).toMatchObject({
      provider: 'local',
      localOnly: true,
      status: 'failed',
    });
  });

  it('keeps the flag when the outbox saves the row', async () => {
    useTranscriptStore.setState({ transcripts: [] });
    await useTranscriptStore.getState().addFailedTranscript({
      id: 't1',
      audioUrl: 'file://docs/transcript-audio/t1.wav',
      provider: 'local',
      localOnly: true,
      errorMessage: 'failed',
    });
    expect(useTranscriptStore.getState().transcripts[0]).toMatchObject({ localOnly: true });
  });
});

it('saves the rerouted text routes when a rerouted retry fails', async () => {
  useTranscriptStore.setState({
    transcripts: [
      failedTranscript({ provider: 'local', cleanupRoute: { mode: 'local', scope: 'cleanup' } }),
    ],
  });
  mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('network down'));
  await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow();
  expect(useTranscriptStore.getState().transcripts[0]).toMatchObject({
    provider: 'cloud',
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
});

it('clears the recovery entry a retry creates, whether it succeeds or fails', async () => {
  useTranscriptStore.setState({ transcripts: [failedTranscript()] });
  await useTranscriptStore.getState().retryTranscript('t1');
  mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('network down'));
  useTranscriptStore.setState({ transcripts: [failedTranscript()] });
  await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow();
  const retryJobIds = mockTranscribeAndCleanup.mock.calls.map(([request]) => request.jobId);
  expect(retryJobIds).toHaveLength(2);
  for (const jobId of retryJobIds) {
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith(jobId);
  }
});

it('does not send a provider recording anywhere while private mode is on', async () => {
  mockProcessingModeState.activeMode = 'private';
  useTranscriptStore.setState({
    transcripts: [
      failedTranscript({
        provider: 'byok',
        inferenceRoute: {
          mode: 'providers',
          scope: 'dictation',
          providerId: 'groq',
          modelId: 'whisper-large-v3-turbo',
          endpoint: 'https://api.groq.com/openai/v1',
        },
      }),
    ],
  });
  await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow(
    'original route',
  );
  expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
});

it('reports a failed durable history write so keyboard recovery keeps its data', async () => {
  mockSaveTranscripts.mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(
    useTranscriptStore.getState().addTranscript({ id: 'recovery', text: 'raw', provider: 'byok' }),
  ).rejects.toThrow('disk unavailable');
  expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
});
it('keeps native provider recovery audio during startup garbage collection', async () => {
  mockGetTranscripts.mockResolvedValueOnce([]);
  mockAppGroupGetItem.mockImplementation((key: string) =>
    key === 'keyboard_recording_job_id'
      ? 'interrupted'
      : key === 'keyboard_upload_audio.interrupted'
        ? 'file://docs/transcript-audio/pending.m4a'
        : null,
  );
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
});

describe('durable provider recovery across all jobs', () => {
  const route = {
    provider: 'byok',
    inferenceRoute: {
      mode: 'providers',
      scope: 'upload',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      endpoint: 'https://api.groq.com/openai/v1',
      credentialRef: 'provider.groq',
    },
    cleanupRoute: { mode: 'local', scope: 'cleanup' },
  } as const;

  it('recovers superseded raw results and interrupted uploads using original routes', async () => {
    mockGetTranscripts.mockResolvedValueOnce([]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      { jobId: 'raw-job', route, requestContext: 'file', result: { text: 'durable raw', route } },
      {
        jobId: 'pending-job',
        route,
        requestContext: 'file',
        audioUri: 'file://docs/transcript-audio/pending.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'raw-job',
          status: 'completed',
          text: 'durable raw',
          ...route,
          cleanupWarning: expect.any(String),
        }),
        expect.objectContaining({
          id: 'pending-job',
          status: 'failed',
          ...route,
          requestContext: 'file',
          audioUrl: 'file://docs/transcript-audio/pending.m4a',
        }),
      ]),
    );
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledTimes(2);
    expect(mockSaveTranscripts.mock.invocationCallOrder[0]).toBeLessThan(
      mockClearKeyboardProviderRecovery.mock.invocationCallOrder[0],
    );
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it("keeps a keyboard job's translation target for its retry and says what a raw row skipped", async () => {
    mockGetTranscripts.mockResolvedValueOnce([
      failedTranscript({ id: 't1', jobId: 't1', translationTarget: 'es' }),
    ]);
    mockTranslationSnapshot.mockReturnValue('es');
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 't1-retry-5',
        route,
        requestContext: 'keyboard',
        result: { text: 'retried raw', route },
      },
      {
        jobId: 'kb-raw',
        route,
        requestContext: 'keyboard',
        result: { text: 'keyboard raw', route },
      },
      {
        jobId: 'kb-pending',
        route,
        requestContext: 'keyboard',
        audioUri: 'file://docs/transcript-audio/kb-pending.m4a',
      },
      {
        jobId: 'file-pending',
        route,
        requestContext: 'file',
        audioUri: 'file://docs/transcript-audio/file-pending.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    const rows = useTranscriptStore.getState().transcripts;
    const byId = (id: string) => rows.find((row) => row.id === id);
    const untranslated =
      'Recovered the raw transcript after an interruption. Cleanup and translation were not repeated.';
    // A raw recovery is final: it wasn't translated, and nothing retries it.
    expect(byId('t1')).toEqual(
      expect.objectContaining({ status: 'completed', cleanupWarning: untranslated }),
    );
    expect(byId('t1')?.translationTarget).toBeUndefined();
    expect(byId('kb-raw')).toEqual(
      expect.objectContaining({ status: 'completed', cleanupWarning: untranslated }),
    );
    expect(byId('kb-raw')?.translationTarget).toBeUndefined();
    // A failed row keeps the target, so its retry translates as the dictation would have.
    expect(byId('kb-pending')).toEqual(
      expect.objectContaining({ status: 'failed', translationTarget: 'es' }),
    );
    expect(byId('kb-pending')?.translatedTo).toBeUndefined();
    expect(byId('file-pending')?.translationTarget).toBeUndefined();
  });

  it('keeps pending recovery data if saving history fails', async () => {
    mockGetTranscripts.mockResolvedValueOnce([]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      { jobId: 'raw-job', route, result: { text: 'durable raw', route } },
    ]);
    mockSaveTranscripts.mockRejectedValueOnce(new Error('disk full'));
    await useTranscriptStore.getState().loadTranscripts();
    expect(mockClearKeyboardProviderRecovery).not.toHaveBeenCalled();
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });

  it('preserves corrupt and active keyboard jobs without inserting duplicate history', async () => {
    mockGetTranscripts.mockResolvedValueOnce([]);
    mockAppGroupGetItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? 'active' : null,
    );
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'active',
        route,
        result: { text: 'keyboard raw', route },
        audioUri: 'file://docs/transcript-audio/active.m4a',
      },
      {
        jobId: 'corrupt',
        error: 'Invalid route',
        audioUri: 'file://docs/transcript-audio/corrupt.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockClearKeyboardProviderRecovery).not.toHaveBeenCalled();
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });
});

it('does not recover or clear a provider job still running during startup hydration', async () => {
  mockGetTranscripts.mockResolvedValueOnce([]);
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    {
      jobId: 'running',
      route: { provider: 'byok' },
      audioUri: 'file://docs/transcript-audio/running.m4a',
    },
  ]);
  await withActiveProviderJob('running', () => useTranscriptStore.getState().loadTranscripts());
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(mockClearKeyboardProviderRecovery).not.toHaveBeenCalled();
  expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
});

describe('saving before history has loaded', () => {
  const stored = [
    failedTranscript({ id: 'old-1', status: 'completed', audioUrl: undefined }),
    failedTranscript({ id: 'old-2', status: 'completed', audioUrl: undefined }),
  ];
  beforeEach(() => {
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    mockGetTranscripts.mockResolvedValue(stored);
  });

  it('keeps stored history when a failed row is saved before the first load', async () => {
    await useTranscriptStore.getState().addFailedTranscript({
      id: 'recovered',
      audioUrl: 'file://tmp/source.m4a',
      provider: 'byok',
      errorMessage: 'interrupted',
    });
    const saved = mockSaveTranscripts.mock.calls.at(-1)?.[0] as Transcript[];
    expect(saved.map((row) => row.id)).toEqual(['old-1', 'old-2', 'recovered']);
  });

  it('keeps stored history when a completed row is saved before the first load', async () => {
    await useTranscriptStore
      .getState()
      .addTranscript({ id: 'recovered', text: 'raw', provider: 'cloud' });
    const saved = mockSaveTranscripts.mock.calls.at(-1)?.[0] as Transcript[];
    expect(saved.map((row) => row.id)).toEqual(['old-1', 'old-2', 'recovered']);
  });

  it('shares one storage read between a concurrent load and an early save', async () => {
    await Promise.all([
      useTranscriptStore.getState().loadTranscripts(),
      useTranscriptStore.getState().addTranscript({ id: 'new', text: 'raw', provider: 'cloud' }),
    ]);
    expect(mockGetTranscripts).toHaveBeenCalledTimes(1);
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual([
      'old-1',
      'old-2',
      'new',
    ]);
  });

  it('refuses to overwrite history it could not read', async () => {
    mockGetTranscripts.mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(
      useTranscriptStore.getState().addTranscript({ id: 'new', text: 'raw', provider: 'cloud' }),
    ).rejects.toThrow();
    expect(mockSaveTranscripts).not.toHaveBeenCalled();
  });
});

describe('a reload while a write is in progress', () => {
  it('never collects audio that a failed row is about to point at', async () => {
    useTranscriptStore.setState({ transcripts: [], isLoaded: true });
    let stored: Transcript[] = [];
    mockGetTranscripts.mockImplementation(async () => stored);
    mockSaveTranscripts.mockImplementation(async (rows: Transcript[]) => {
      stored = rows;
    });
    let finishRetain!: (uri: string) => void;
    mockRetainTranscriptAudio.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRetain = resolve;
        }),
    );
    const write = useTranscriptStore.getState().addFailedTranscript({
      id: 'new',
      audioUrl: 'file://tmp/source.m4a',
      provider: 'cloud',
      errorMessage: 'network down',
    });
    for (let index = 0; index < 10 && !finishRetain; index++) await Promise.resolve();
    const reload = useTranscriptStore.getState().loadTranscripts();
    for (let index = 0; index < 10; index++) await Promise.resolve();
    finishRetain('file://docs/transcript-audio/new.m4a');
    await Promise.all([write, reload]);
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });
});

describe('a write during a reload', () => {
  it('keeps the written row when the reload read storage before the write', async () => {
    useTranscriptStore.setState({ transcripts: [], isLoaded: true });
    let finishRead!: (rows: Transcript[]) => void;
    mockGetTranscripts.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    const reload = useTranscriptStore.getState().loadTranscripts();
    for (let index = 0; index < 10 && !finishRead; index++) await Promise.resolve();
    const write = useTranscriptStore
      .getState()
      .addTranscript({ id: 'new', text: 'raw', provider: 'cloud' });
    for (let index = 0; index < 10; index++) await Promise.resolve();
    finishRead([]);
    await Promise.all([reload, write]);
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual(['new']);
  });
});

describe('recovering a retry that was killed mid-request', () => {
  const route = {
    provider: 'byok',
    inferenceRoute: {
      mode: 'providers',
      scope: 'dictation',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      endpoint: 'https://api.groq.com/openai/v1',
      credentialRef: 'provider.groq',
    },
  } as const;
  const original = (): Transcript =>
    failedTranscript({ id: 't1', jobId: 'job-1', provider: 'byok', updatedAt: Date.now() });

  it('completes the original row with the recovered text instead of adding a row', async () => {
    mockGetTranscripts.mockResolvedValueOnce([original()]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'job-1-retry-1700000000000',
        route,
        requestContext: 'keyboard',
        result: { text: 'recovered words', route },
        audioUri: 'file://docs/transcript-audio/t1.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    const rows = useTranscriptStore.getState().transcripts;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 't1',
      status: 'completed',
      text: 'recovered words',
      audioUrl: undefined,
      errorMessage: undefined,
    });
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-1-retry-1700000000000');
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });

  it('keeps one failed row for an interrupted retry instead of two sharing its audio', async () => {
    mockGetTranscripts.mockResolvedValueOnce([original()]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'job-1-retry-1700000000000',
        route,
        requestContext: 'keyboard',
        audioUri: 'file://docs/transcript-audio/t1.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    const rows = useTranscriptStore.getState().transcripts;
    expect(rows).toEqual([
      expect.objectContaining({
        id: 't1',
        status: 'failed',
        audioUrl: 'file://docs/transcript-audio/t1.m4a',
      }),
    ]);
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-1-retry-1700000000000');
    expect(mockGarbageCollectTranscriptAudio).not.toHaveBeenCalled();
  });

  it('matches a retry of a row without a job id by the row id', async () => {
    mockGetTranscripts.mockResolvedValueOnce([{ ...original(), jobId: undefined }]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 't1-retry-1700000000000',
        route,
        requestContext: 'recording',
        audioUri: 'file://docs/transcript-audio/t1.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual(['t1']);
  });

  it('settles a comparison response that returned before a restart as its own row, leaving the original', async () => {
    mockGetTranscripts.mockResolvedValueOnce([original()]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'job-1-compare-1700000000000',
        route,
        requestContext: 'recording',
        result: { text: 'compared words', route },
        audioUri: 'file://docs/transcript-audio/kept-t1.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    const rows = useTranscriptStore.getState().transcripts;
    expect(rows.map((row) => row.id).sort()).toEqual(['job-1-compare-1700000000000', 't1']);
    expect(rows.find((row) => row.id === 't1')).toMatchObject({
      status: 'failed',
      audioUrl: 'file://docs/transcript-audio/t1.m4a',
    });
    expect(rows.find((row) => row.id === 'job-1-compare-1700000000000')).toMatchObject({
      status: 'completed',
      text: 'compared words',
    });
    expect(rows.find((row) => row.id === 'job-1-compare-1700000000000')?.audioUrl).toBeUndefined();
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-1-compare-1700000000000');
  });

  it('publishes no comparison response whose recording was deleted before the restart', async () => {
    mockGetTranscripts.mockResolvedValueOnce([]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'job-1-compare-1700000000000',
        route,
        requestContext: 'recording',
        result: { text: 'compared words', route },
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-1-compare-1700000000000');
  });

  it('drops an interrupted comparison without adopting the copy it read', async () => {
    mockGetTranscripts.mockResolvedValueOnce([original()]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      {
        jobId: 'job-1-compare-1700000000000',
        route,
        requestContext: 'recording',
        audioUri: 'file://docs/transcript-audio/kept-t1.m4a',
      },
    ]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual(['t1']);
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-1-compare-1700000000000');
  });
});

describe('retry destination in Bring Your Own Key mode', () => {
  const currentRoute = {
    provider: 'byok',
    inferenceRoute: {
      mode: 'providers',
      scope: 'dictation',
      providerId: 'openai',
      modelId: 'gpt-4o-mini-transcribe',
      endpoint: 'https://api.openai.com/v1',
      credentialRef: 'provider.openai',
    },
    cleanupUnavailable: 'Choose a cleanup provider in AI Models. Your raw transcript is saved.',
  } as const;
  beforeEach(() => {
    mockProcessingModeState.activeMode = 'providers';
    mockSnapshotTranscriptionJob.mockReturnValue(currentRoute);
  });

  it('sends a Cloud recording to the current dictation provider, not back to Cloud', async () => {
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } })],
    });
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockSnapshotTranscriptionJob).toHaveBeenCalledWith('dictation');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'byok',
        inferenceRoute: currentRoute.inferenceRoute,
        cleanupRoute: undefined,
        cleanupUnavailable: currentRoute.cleanupUnavailable,
      }),
      expect.anything(),
    );
  });

  it('follows the current upload choice for a Cloud file upload', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    });
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ provider: 'local', requestContext: 'file' })],
    });
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockSnapshotTranscriptionJob).toHaveBeenCalledWith('upload');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'cloud', inferenceRoute: undefined }),
      expect.anything(),
    );
  });

  it('keeps a provider recording on its original route', async () => {
    const original = {
      mode: 'providers',
      scope: 'dictation',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      endpoint: 'https://api.groq.com/openai/v1',
      credentialRef: 'provider.groq',
    } as const;
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ provider: 'byok', inferenceRoute: original })],
    });
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockSnapshotTranscriptionJob).not.toHaveBeenCalled();
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'byok', inferenceRoute: original }),
      expect.anything(),
    );
  });

  it('keeps a failed rerouted recording on its own route, so it follows the mode again', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('network down'));
    await expect(useTranscriptStore.getState().retryTranscript('t1')).rejects.toThrow();
    const saved = useTranscriptStore.getState().transcripts[0];
    expect(saved.provider).toBe(failedTranscript().provider);
    expect(saved.inferenceRoute).toBeUndefined();
    expect(saved.status).toBe('failed');

    mockProcessingModeState.activeMode = 'cloud';
    mockTranscribeAndCleanup.mockClear();
    await useTranscriptStore.getState().retryTranscript('t1');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'cloud', inferenceRoute: undefined }),
      expect.anything(),
    );
  });
});

describe('clearing history', () => {
  it('retries direct outbox erasure at load even when retained audio erasure fails', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
      mockErasePendingAudio.mockRejectedValueOnce(new Error('audio unavailable'));
      mockEraseCoveredDirectOutbox.mockClear();
      useTranscriptStore.setState({ isLoaded: false });
      await useTranscriptStore.getState().loadTranscripts();
      expect(mockEraseCoveredDirectOutbox).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it('commits the native fence, clears History, then proves and erases covered audio, refusing an unconfirmed fence', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
      useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
      mockTakeClear.mockImplementationOnce(() => {
        throw new Error('fence write refused');
      });
      await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
        'fence write refused',
      );
      expect(mockClearTranscripts).not.toHaveBeenCalled();
      expect(useTranscriptStore.getState().transcripts).toHaveLength(1);
      await useTranscriptStore.getState().clearTranscripts();
      expect(mockTakeClear.mock.invocationCallOrder[1]).toBeLessThan(
        mockClearTranscripts.mock.invocationCallOrder[0],
      );
      expect(mockClearTranscripts.mock.invocationCallOrder[0]).toBeLessThan(
        mockErasePendingAudio.mock.invocationCallOrder[0],
      );
      expect(useTranscriptStore.getState().transcripts).toEqual([]);
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it('inventories persisted History even when the loaded list is stale', async () => {
    const persisted = failedTranscript({
      id: '1700000000000-abc',
      jobId: '1700000000000-abc-retry-1700000001234',
    });
    useTranscriptStore.setState({ transcripts: [], isLoaded: true });
    mockGetTranscripts.mockResolvedValueOnce([persisted]);
    await useTranscriptStore.getState().clearTranscripts();
    expect(mockTakeClear).toHaveBeenCalledWith(JSON.stringify([persisted]));
  });

  it.each(['refused deletion', 'unreadable erasure state'])(
    'reports %s after preserving the committed Clear',
    async (failure) => {
      const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
      try {
        useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
        if (failure === 'refused deletion')
          mockErasePendingAudio.mockResolvedValueOnce(['take-42']);
        else mockErasePendingAudio.mockRejectedValueOnce(new Error('unreadable'));
        await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
          'History was cleared, but some recovery data could not be erased.',
        );
        expect(mockTakeClear).toHaveBeenCalled();
        expect(mockClearTranscripts).toHaveBeenCalled();
        expect(useTranscriptStore.getState().transcripts).toEqual([]);
        expect(useTranscriptStore.getState().error).toMatch(/could not be erased/);
      } finally {
        Object.defineProperty(Platform, 'OS', descriptor);
      }
    },
  );

  it.each(['leftover row', 'unreadable History'])(
    'reports %s when History erasure cannot be verified',
    async (failure) => {
      useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
      mockGetTranscripts.mockResolvedValueOnce([failedTranscript()]);
      if (failure === 'leftover row')
        mockGetTranscripts.mockResolvedValueOnce([failedTranscript()]);
      else mockGetTranscripts.mockRejectedValueOnce(new Error('storage unavailable'));
      await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
        'Failed to clear transcription history',
      );
      expect(mockClearTranscripts).toHaveBeenCalled();
      expect(useTranscriptStore.getState().transcripts).toEqual([]);
    },
  );

  it('proves nothing against a History that still holds rows after Clear on iOS', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
      useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
      mockGetTranscripts.mockResolvedValueOnce([failedTranscript()]);
      mockGetTranscripts.mockResolvedValueOnce([failedTranscript()]);
      await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
        'Failed to clear transcription history',
      );
      expect(mockErasePendingAudio).not.toHaveBeenCalled();
      expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it("deletes a row's recording on iOS only through the native proof", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
      useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
      await useTranscriptStore.getState().deleteTranscript('t1');
      expect(mockTakeCancel).toHaveBeenCalledWith('t1');
      expect(mockErasePendingAudio).toHaveBeenCalledTimes(1);
      expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
      expect(useTranscriptStore.getState().transcripts).toEqual([]);
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it('reports a retained recording deletion failure after committing Clear', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
    mockGetTranscripts.mockResolvedValueOnce([failedTranscript()]);
    mockErasePendingAudio.mockResolvedValueOnce(['t1']);
    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
      'History was cleared, but some recovery data could not be erased.',
    );
    expect(mockClearTranscripts).toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  it('reports an outbox erasure refusal after committing Clear', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
    mockClearKeyboardDirectOutbox.mockRejectedValueOnce(new Error('outbox refused'));
    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
      'History was cleared, but some recovery data could not be erased.',
    );
    expect(mockClearTranscripts).toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  it('reports an unreadable legacy recovery inventory after committing Clear', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()], isLoaded: true });
    mockListPendingProviderRecoveryJobs.mockImplementationOnce(() => {
      throw new Error('unreadable inventory');
    });
    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
      'History was cleared, but some recovery data could not be erased.',
    );
    expect(mockClearTranscripts).toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  beforeEach(() => {
    useHandoffStore.setState({ isActive: false, isTranscribing: false });
    mockClearKeyboardDirectOutbox.mockResolvedValue(undefined);
  });

  const load = async (rows: Transcript[]) => {
    mockGetTranscripts.mockResolvedValue(rows);
    mockClearTranscripts.mockImplementation(async () => {
      mockGetTranscripts.mockResolvedValue([]);
    });
    useTranscriptStore.setState({
      transcripts: [],
      currentTranscript: rows[0] ?? null,
      isLoaded: false,
      error: null,
    });
    await useTranscriptStore.getState().loadTranscripts();
    jest.clearAllMocks();
    mockDeleteManagedTranscriptAudio.mockResolvedValue(undefined);
    mockClearKeyboardDirectOutbox.mockResolvedValue(undefined);
  };

  it('clears rows, audio and the direct outbox and delegates orphan erasure to native', async () => {
    await load([
      failedTranscript({ updatedAt: Date.now() }),
      failedTranscript({ id: 't2', status: 'completed', text: 'done', audioUrl: undefined }),
    ]);

    await useTranscriptStore.getState().clearTranscripts();

    expect(mockClearTranscripts).toHaveBeenCalledTimes(1);
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(useTranscriptStore.getState().currentTranscript).toBeNull();
    expect(useTranscriptStore.getState().isLoading).toBe(false);
    expect(useTranscriptStore.getState().error).toBeNull();
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
    expect(mockClearKeyboardDirectOutbox).toHaveBeenCalledTimes(1);
    expect(mockErasePendingAudio).toHaveBeenCalled();
    expect(mockAppGroupRemoveItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
  });

  it('drops idle recovery entries including stale keyboard_recording_job_id, while keeping active handoff and provider jobs', async () => {
    await load([failedTranscript({ updatedAt: Date.now() })]);
    useHandoffStore.setState({ isActive: true });
    mockAppGroupGetItem.mockImplementation((key) => {
      if (key === 'keyboard_recording_job_id') return 'job-handoff';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return 'job-handoff';
      return null;
    });
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      { jobId: 'job-idle' },
      { jobId: 'job-handoff', audioUri: 'file://docs/transcript-audio/handoff.m4a' },
      { jobId: 'job-provider-live', audioUri: 'file://docs/transcript-audio/provider.m4a' },
    ]);

    await withActiveProviderJob('job-provider-live', () =>
      useTranscriptStore.getState().clearTranscripts(),
    );

    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledTimes(1);
    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-idle');
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalledWith(
      'file://docs/transcript-audio/handoff.m4a',
    );
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalledWith(
      'file://docs/transcript-audio/provider.m4a',
    );
    // Orphan slot belonging to the live handoff is spared.
    expect(mockAppGroupRemoveItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
  });

  it('keeps an idle provider recovery record whose audio is not proved erased and reports Clear incomplete', async () => {
    await load([failedTranscript({ updatedAt: Date.now() })]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      { jobId: 'job-idle', audioUri: 'file://docs/transcript-audio/idle.m4a' },
    ]);

    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
      'History was cleared, but some recovery data could not be erased.',
    );

    expect(mockClearKeyboardProviderRecovery).not.toHaveBeenCalled();
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
  });

  it('drops recovery entry for a stale keyboard_recording_job_id when no handoff is active', async () => {
    await load([failedTranscript({ updatedAt: Date.now() })]);
    mockAppGroupGetItem.mockImplementation((key) =>
      key === 'keyboard_recording_job_id' ? 'job-stale' : null,
    );
    mockListPendingProviderRecoveryJobs.mockReturnValue([{ jobId: 'job-stale' }]);

    await useTranscriptStore.getState().clearTranscripts();

    expect(mockClearKeyboardProviderRecovery).toHaveBeenCalledWith('job-stale');
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
  });

  it('reports an unreadable inventory and finishes the other cleanup after Clear', async () => {
    await load([failedTranscript({ updatedAt: Date.now() })]);
    mockListPendingProviderRecoveryJobs.mockImplementationOnce(() => {
      throw new Error('app group unavailable');
    });
    mockClearKeyboardDirectOutbox.mockRejectedValueOnce(new Error('outbox io'));
    mockErasePendingAudio.mockResolvedValueOnce(['t1']);

    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
      'History was cleared, but some recovery data could not be erased.',
    );

    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(useTranscriptStore.getState().currentTranscript).toBeNull();
    expect(useTranscriptStore.getState().isLoading).toBe(false);
    expect(useTranscriptStore.getState().error).toMatch(/could not be erased/);
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
    expect(mockErasePendingAudio).toHaveBeenCalled();
  });

  it('refuses Clear when stored History cannot be inventoried', async () => {
    mockGetTranscripts.mockRejectedValueOnce(new Error('corrupt json'));
    useTranscriptStore.setState({ transcripts: [], isLoaded: false, error: 'corrupt json' });

    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow('corrupt json');

    expect(mockTakeClear).not.toHaveBeenCalled();
    expect(mockClearTranscripts).not.toHaveBeenCalled();
    expect(useTranscriptStore.getState().isLoaded).toBe(false);
  });

  it('spares audio used by an in-flight retry and lets the retry clean it up without resurrecting the row', async () => {
    await load([failedTranscript({ updatedAt: Date.now() })]);
    let failRetry!: (error: Error) => void;
    mockTranscribeAndCleanup.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failRetry = reject;
        }),
    );

    const retryPromise = useTranscriptStore.getState().retryTranscript('t1');
    await Promise.resolve();
    await Promise.resolve();

    await useTranscriptStore.getState().clearTranscripts();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalledWith(
      'file://docs/transcript-audio/t1.m4a',
    );

    failRetry(new Error('network down'));
    await expect(retryPromise).rejects.toThrow('network down');

    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled(); // iOS deletes only through the native proof
  });

  it('keeps history and reports the failure when storage refuses', async () => {
    const row = failedTranscript({ updatedAt: Date.now() });
    await load([row]);
    mockListPendingProviderRecoveryJobs.mockReturnValue([
      { jobId: 'job-idle', audioUri: 'file://docs/transcript-audio/idle.m4a' },
    ]);
    mockClearTranscripts.mockRejectedValueOnce(new Error('disk'));

    await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow('disk');

    expect(useTranscriptStore.getState().transcripts).toHaveLength(1);
    expect(useTranscriptStore.getState().currentTranscript).toEqual(row);
    expect(useTranscriptStore.getState().isLoading).toBe(false);
    expect(useTranscriptStore.getState().error).toBe('disk');
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
    expect(mockClearKeyboardProviderRecovery).not.toHaveBeenCalled();
    expect(mockClearKeyboardDirectOutbox).not.toHaveBeenCalled();
  });

  it('preserves spokenDurationMs across retry and backfills from duration when absent on dictation retry', async () => {
    const now = Date.now();
    await load([
      failedTranscript({
        id: 'with-spoken',
        updatedAt: now,
        spokenDurationMs: 4321,
        duration: 4.3,
      }),
      failedTranscript({
        id: 'legacy-failed',
        updatedAt: now,
        duration: 2.5,
        requestContext: 'keyboard',
      }),
    ]);

    mockTranscribeAndCleanup.mockResolvedValue({
      text: 'Retried text',
      originalText: 'Retried text',
      transcription: { duration: 0, provider: 'cloud' },
    });

    const first = await useTranscriptStore.getState().retryTranscript('with-spoken');
    expect(first.spokenDurationMs).toBe(4321);

    const second = await useTranscriptStore.getState().retryTranscript('legacy-failed');
    expect(second.spokenDurationMs).toBe(2500);
  });
});

// OPEN-6: "Try with…" reruns a saved take through another dictation profile.
describe('a legacy History retry that releases its last source', () => {
  // OPEN-72: a keyboard row is a known dictation. A legacy 'recording' row is not: note dictations
  // carry the same tag, so it keeps nothing below.
  it.each(['keyboard'] as const)(
    'keeps a known %s dictation for seven days before the source is erased',
    async (requestContext) => {
      const order: string[] = [];
      mockRetainTranscriptAudio.mockImplementation(
        (_uri: string, input: { transcriptId: string }) => {
          order.push(`copy:${input.transcriptId}`);
          return `file://docs/transcript-audio/${input.transcriptId}.m4a`;
        },
      );
      mockDeleteManagedTranscriptAudio.mockImplementation(async () => {
        order.push('erase');
      });
      const row = failedTranscript({ requestContext, jobId: undefined });
      useTranscriptStore.setState({ transcripts: [row] });
      const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
      try {
        await useTranscriptStore.getState().retryTranscript('t1');
      } finally {
        Object.defineProperty(Platform, 'OS', descriptor);
      }
      expect(order).toEqual(['copy:kept-t1', 'erase']);
      expect(mockSaveKeptTakeAudio).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 't1' })]),
      );
    },
  );

  // OPEN-72: an upload never is a dictation, so its audio is not kept.
  it.each(['file', 'recording'] as const)(
    'keeps no copy of a legacy %s row after a successful Retry',
    async (requestContext) => {
      const row = failedTranscript({ requestContext, jobId: undefined });
      useTranscriptStore.setState({ transcripts: [row] });
      const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
      try {
        await useTranscriptStore.getState().retryTranscript('t1');
      } finally {
        Object.defineProperty(Platform, 'OS', descriptor);
      }
      expect(mockSaveKeptTakeAudio).not.toHaveBeenCalled();
    },
  );

  // OPEN-72: a row that never recorded where it came from may be a file or keyboard take.
  it('keeps no copy of a row whose source is unknown, and offers it no Try with', async () => {
    const row = failedTranscript({ requestContext: undefined, jobId: undefined });
    useTranscriptStore.setState({ transcripts: [row] });
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    try {
      await useTranscriptStore.getState().retryTranscript('t1');
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
    expect(mockSaveKeptTakeAudio).not.toHaveBeenCalled();
    const { tryWithProfileIssue } =
      jest.requireActual<typeof import('@/lib/tryWithProfiles')>('@/lib/tryWithProfiles');
    expect(tryWithProfileIssue({ ...row, requestContext: undefined }, undefined)).toBe(
      'Try with another profile is available for app dictations only.',
    );
  });
});

// An in-memory stand-in for the native take owner, with the shape the comparison drives: a take of
// its own, its context, one winner, and the acknowledgement History gives it.
function installFakeTakeAuthority(): {
  created: string[];
  contexts: Map<string, string>;
  winners: Map<
    string,
    {
      ordinal: number;
      version: string;
      silent: boolean;
      historyAcknowledged: boolean;
      payload?: string;
    }
  >;
  live: string[];
} {
  const contexts = new Map<string, string>();
  const winners = new Map<
    string,
    {
      ordinal: number;
      version: string;
      silent: boolean;
      historyAcknowledged: boolean;
      payload?: string;
    }
  >();
  const created: string[] = [];
  const live: string[] = [];
  const authority = (
    jest.requireMock('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: Record<string, unknown> };
    }
  ).AppGroupStorage.takeAuthority;
  Object.assign(authority, {
    createWithContext: jest.fn((id: string, raw: string) => {
      contexts.set(id, raw);
      created.push(id);
      live.push(id);
      return 0;
    }),
    readContext: jest.fn((id: string) => contexts.get(id) ?? null),
    listLive: jest.fn(() => [...live]),
    cancel: mockTakeCancel,
    retainAudio: jest.fn(async (id: string) => `file://docs/transcript-audio/${id}.m4a`),
    registerContinuation: jest.fn(() => 1),
    registerRetry: jest.fn(() => 1),
    bindProvider: jest.fn(),
    classifyCloud: jest.fn(() => 'pending'),
    classifyProvider: jest.fn(() => 'pending'),
    recordVerdict: jest.fn(
      (id: string, ordinal: number, verdict: { kind: string; payload?: string }) => {
        if (verdict.kind === 'success')
          winners.set(id, {
            ordinal,
            version: `w-${id}`,
            silent: false,
            historyAcknowledged: false,
            payload: verdict.payload,
          });
        return ordinal;
      },
    ),
    recordRecoveredSuccess: jest.fn(
      (id: string, ordinal: number, _ids: string[], payload: string) => {
        winners.set(id, {
          ordinal,
          version: `w-${id}`,
          silent: false,
          historyAcknowledged: false,
          payload,
        });
        return ordinal;
      },
    ),
    readWinner: jest.fn((id: string) => winners.get(id) ?? null),
    acknowledgeHistory: jest.fn((id: string) => {
      const winner = winners.get(id);
      if (winner) winners.set(id, { ...winner, historyAcknowledged: true });
    }),
    beginVerifiedAudioErasure: jest.fn(async () => ({})),
    finishVerifiedAudioErasure: jest.fn(async () => true),
    copyAppInitial: jest.fn(async () => true),
    claimAppDelivery: jest.fn((id: string) => {
      const index = live.indexOf(id);
      if (index >= 0) live.splice(index, 1);
      return 'claimed';
    }),
  });
  // History reads back what it saved, as the real store does.
  mockSaveTranscripts.mockImplementation(async (rows: Transcript[]) => {
    mockGetTranscripts.mockResolvedValue(rows);
  });
  return { created, contexts, winners, live };
}

describe('Try with another profile', () => {
  let owner: ReturnType<typeof installFakeTakeAuthority>;
  beforeEach(() => {
    owner = installFakeTakeAuthority();
    keepsAppRecording();
    mockTranscribeAndCleanup.mockResolvedValue({
      text: 'clean transcript',
      originalText: 'raw transcript',
      transcription: {
        text: 'raw transcript',
        duration: 3,
        provider: 'cloud',
        guardedTransferIds: ['transfer-1'],
      },
      cleanupApplied: true,
      fusedCleanup: false,
    });
  });
  const appRecording = (): Transcript =>
    failedTranscript({ requestContext: 'recording', keyboardTone: undefined });
  // Only the kept-audio index says a row is a Home dictation, so a profile rerun reads its entry.
  const keepsAppRecording = (): void => {
    mockLoadKeptTakeAudio.mockReturnValue([
      { id: 't1', uri: appRecording().audioUrl!, expiresAt: Date.now() + 60_000 },
    ]);
  };

  it('reruns an app recording through Offline: local speech, Apple cleanup, its prompt', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'offline' });
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'local',
        localModel: 'parakeet-v3',
        cleanupRoute: { mode: 'local', scope: 'cleanup', modelId: 'apple-fm' },
        profile: expect.objectContaining({
          cleanupOptions: expect.objectContaining({ prompt: expect.stringContaining('${output}') }),
        }),
      }),
      expect.anything(),
    );
  });

  it('refuses a profile that does not exist and sends nothing', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'gone' }),
    ).rejects.toThrow('no longer exists');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('keeps a keyboard take on its own route', async () => {
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ takeTracked: true } as Partial<Transcript>)],
    });
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' }),
    ).rejects.toThrow('app dictations only');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('keeps an Offline rerun off every server: no analytics event, flagged local-only', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'We met Monday.',
      originalText: 'we met monday',
      cleanupApplied: true,
      fusedCleanup: false,
      transcription: { text: 'We met Monday.', provider: 'local', duration: 2 },
    });
    const saved = await useTranscriptStore
      .getState()
      .retryTranscript('t1', { profileId: 'offline' });
    expect(saved.localOnly).toBe(true);
    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });

  it('sends a comparison under its own durable job id, never the Retry id a restart would settle onto the row', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'We met Monday.',
      originalText: 'we met monday',
      cleanupApplied: true,
      fusedCleanup: false,
      transcription: {
        text: 'We met Monday.',
        provider: 'cloud',
        duration: 2,
        guardedTransferIds: ['transfer-1'],
      },
    });
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
    const sent = mockTranscribeAndCleanup.mock.calls.at(-1)![0] as { jobId: string };
    expect(sent.jobId).toMatch(/-compare-\d+$/);
    expect(sent.jobId).not.toMatch(/-retry-/);
  });

  it('tells an ordinary Retry already underway to stop sending once its row is deleted', async () => {
    useTranscriptStore.setState({ transcripts: [failedTranscript()] });
    const seen: boolean[] = [];
    mockTranscribeAndCleanup.mockImplementationOnce(
      async (_request: unknown, lifecycle?: { shouldCancel?: () => boolean }) => {
        seen.push(lifecycle?.shouldCancel?.() === true);
        useTranscriptStore.setState({ transcripts: [] });
        seen.push(lifecycle?.shouldCancel?.() === true);
        throw new Error('stopped');
      },
    );
    await useTranscriptStore
      .getState()
      .retryTranscript('t1')
      .catch(() => undefined);
    expect(seen).toEqual([false, true]);
  });

  it('tells the cleanup pass to stop once the compared recording is gone, so no unfinished comparison sends', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    let seen: boolean[] = [];
    mockTranscribeAndCleanup.mockImplementationOnce(
      async (_request: unknown, lifecycle?: { shouldCancel?: () => boolean }) => {
        seen.push(lifecycle?.shouldCancel?.() === true);
        useTranscriptStore.setState({ transcripts: [] });
        seen.push(lifecycle?.shouldCancel?.() === true);
        throw new Error('stopped');
      },
    );
    await useTranscriptStore
      .getState()
      .retryTranscript('t1', { profileId: 'online' })
      .catch(() => undefined);
    expect(seen).toEqual([false, true]);
  });

  it('saves, reports and syncs nothing when Clear removed the source mid-rerun, and leaves its kept copy to the index', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    mockTranscribeAndCleanup.mockImplementationOnce(async () => {
      useTranscriptStore.setState({ transcripts: [] });
      return {
        text: 'We met Monday.',
        originalText: 'we met monday',
        cleanupApplied: true,
        fusedCleanup: false,
        transcription: {
          text: 'We met Monday.',
          provider: 'cloud',
          duration: 2,
          guardedTransferIds: ['transfer-1'],
        },
      };
    });
    try {
      await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
    // The kept copy belongs to the index, which erases it, never the rerun.
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
  });

  it('never deletes the kept copy of a cleared source, however many reruns were running', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const row = appRecording();
    useTranscriptStore.setState({ transcripts: [row], isLoaded: true });
    const releases: Array<() => void> = [];
    const result = {
      text: 'We met Monday.',
      originalText: 'we met monday',
      cleanupApplied: true,
      fusedCleanup: false,
      transcription: {
        text: 'We met Monday.',
        provider: 'cloud',
        duration: 2,
        guardedTransferIds: ['transfer-1'],
      },
    };
    mockTranscribeAndCleanup.mockImplementation(
      () => new Promise((resolve) => releases.push(() => resolve(result))),
    );
    try {
      const first = useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
      const second = useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
      await jest.requireActual<typeof import('timers/promises')>('timers/promises').setImmediate();
      expect(releases).toHaveLength(2);
      await useTranscriptStore.getState().clearTranscripts();
      // Clear removes the row's own file once; a rerun reading the kept copy never adds a delete.
      expect(mockDeleteManagedTranscriptAudio).toHaveBeenCalledTimes(1);
      releases[0]();
      await first;
      releases[1]();
      await second;
      expect(mockDeleteManagedTranscriptAudio).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it('adds the rerun as its own row and leaves the recording row and its audio for Retry', async () => {
    const original = { ...appRecording(), clientTranscriptionId: 'recording-t1', retryCount: 2 };
    useTranscriptStore.setState({ transcripts: [original] });
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'We met Monday.',
      originalText: 'we met monday',
      cleanupApplied: true,
      fusedCleanup: false,
      transcription: { text: 'We met Monday.', provider: 'local', duration: 2 },
    });
    const added = await useTranscriptStore
      .getState()
      .retryTranscript('t1', { profileId: 'offline' });
    const rows = useTranscriptStore.getState().transcripts;
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === 't1')).toEqual(original);
    expect(added.id).not.toBe('t1');
    expect(added.clientTranscriptionId).not.toBe('recording-t1');
    expect(added.status).toBe('completed');
    expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
  });

  it('sends a comparison as a guarded take of its own, for Cloud and for BYOK alike', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
    const sent = mockTranscribeAndCleanup.mock.calls.at(-1)![0] as {
      jobId: string;
      guardedTake?: { takeId: string; attempt: number };
    };
    expect(owner.created).toEqual([sent.jobId]);
    expect(sent.guardedTake).toMatchObject({ takeId: sent.jobId, attempt: 0 });
  });

  it('does not send the recording again while an earlier comparison of it is still unsettled', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    owner.live.push('job-1-compare-1731000000000');
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' }),
    ).rejects.toThrow('earlier comparison');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    expect(owner.created).toEqual([]);
  });

  it('sends nothing and leaves no live placeholder when the recording is deleted while its copy is made', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    const authority = (
      jest.requireMock('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: { retainAudio: jest.Mock } };
      }
    ).AppGroupStorage.takeAuthority;
    authority.retainAudio.mockImplementationOnce(async (id: string) => {
      useTranscriptStore.setState({ transcripts: [] });
      return `file://docs/transcript-audio/${id}.m4a`;
    });
    mockTakeCancel.mockClear();
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' }),
    ).rejects.toThrow('deleted before the comparison');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    expect(mockTakeCancel).toHaveBeenCalledWith(owner.created[0]);
    expect(mockErasePendingAudio).toHaveBeenCalled();
  });

  it('lets a second comparison run after the first one succeeded, while its take is still live', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    const clock = jest.spyOn(Date, 'now');
    clock.mockReturnValue(1731000000000);
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
    const [first] = owner.created;
    // The owner keeps a settled take live until its audio release finishes.
    owner.live.push(first);
    expect(owner.winners.get(first)?.historyAcknowledged).toBe(true);
    clock.mockReturnValue(1731000005000);
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'offline' });
    clock.mockRestore();
    expect(owner.created).toEqual([first, 'job-1-compare-1731000005000']);
  });

  it('asks the owner to keep no audio for a comparison, so the recording keeps its own seven days', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    await useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' });
    const { decodeNativeTakeContext } = jest.requireActual<
      typeof import('@/lib/nativeKeyboardContext')
    >('@/lib/nativeKeyboardContext');
    expect(
      decodeNativeTakeContext(owner.contexts.get(owner.created[0])!).keepAudio,
    ).toBeUndefined();
  });

  it('cancels a restarted comparison whose recording was cleared, and publishes nothing', async () => {
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    mockGetTranscripts.mockResolvedValue([]);
    owner.live.push('job-1-compare-1731000000000');
    owner.contexts.set(
      'job-1-compare-1731000000000',
      jest
        .requireActual<typeof import('@/lib/nativeKeyboardContext')>('@/lib/nativeKeyboardContext')
        .encodeNativeAppContext({
          route: { provider: 'cloud' },
          language: null,
          localModel: null,
          cleanupEnabled: true,
          usageIdentity: null,
        }),
    );
    owner.winners.set('job-1-compare-1731000000000', {
      ordinal: 0,
      version: 'w-1',
      silent: false,
      historyAcknowledged: false,
      payload: '{}',
    });
    const cancel = jest.fn();
    (
      jest.requireMock('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: Record<string, unknown> };
      }
    ).AppGroupStorage.takeAuthority.cancel = cancel;
    await useTranscriptStore.getState().loadTranscripts();
    expect(cancel).toHaveBeenCalledWith('job-1-compare-1731000000000');
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  describe('when the compared recording is deleted', () => {
    const takeId = 'job-1-compare-1731000000000';
    const placeholder = (): Transcript =>
      ({
        ...appRecording(),
        id: takeId,
        jobId: takeId,
        status: 'failed',
        takeTracked: true,
      }) as Transcript;
    const asIos = async (run: () => Promise<void>): Promise<void> => {
      const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
      try {
        await run();
      } finally {
        Object.defineProperty(Platform, 'OS', descriptor);
      }
    };

    it('cancels the unfinished comparison takes and drops their rows before the verified erasure', async () => {
      await asIos(async () => {
        useTranscriptStore.setState({
          transcripts: [appRecording(), placeholder()],
          isLoaded: true,
        });
        owner.live.push(takeId);
        mockTakeCancel.mockClear();
        const order: string[] = [];
        mockSaveTranscripts.mockImplementation(async (rows: Transcript[]) => {
          order.push(`save:${rows.map((row) => row.id).join(',')}`);
        });
        mockErasePendingAudio.mockImplementationOnce(async () => {
          order.push('erase');
          return [];
        });
        await useTranscriptStore.getState().deleteTranscript('t1');
        expect(mockTakeCancel).toHaveBeenCalledWith('t1');
        expect(mockTakeCancel).toHaveBeenCalledWith(takeId);
        expect(order).toEqual(['save:', 'erase']);
        expect(useTranscriptStore.getState().transcripts).toEqual([]);
      });
    });

    it('keeps an already saved comparison and its take, so it survives the next History load', async () => {
      await asIos(async () => {
        const saved = {
          ...placeholder(),
          status: 'completed',
          text: 'Saved comparison',
        } as Transcript;
        useTranscriptStore.setState({ transcripts: [appRecording(), saved], isLoaded: true });
        owner.live.push(takeId);
        mockTakeCancel.mockClear();
        let persisted: Transcript[] = [];
        mockSaveTranscripts.mockImplementation(async (rows: Transcript[]) => {
          persisted = rows;
        });
        await useTranscriptStore.getState().deleteTranscript('t1');
        expect(mockTakeCancel).toHaveBeenCalledWith('t1');
        expect(mockTakeCancel).not.toHaveBeenCalledWith(takeId);
        expect(mockTakeCancel.mock.invocationCallOrder[0]).toBeLessThan(
          mockErasePendingAudio.mock.invocationCallOrder[0],
        );
        expect(persisted.map((row) => row.id)).toEqual([takeId]);
        useTranscriptStore.setState({ transcripts: [], isLoaded: false });
        mockGetTranscripts.mockResolvedValue(persisted);
        await useTranscriptStore.getState().loadTranscripts();
        expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual([takeId]);
      });
    });

    it('does not call the erasure confirmed when a comparison take could not be cancelled', async () => {
      await asIos(async () => {
        useTranscriptStore.setState({
          transcripts: [appRecording(), placeholder()],
          isLoaded: true,
        });
        owner.live.push(takeId);
        mockTakeCancel.mockImplementation((id: string) => {
          if (id === takeId) throw new Error('owner refused');
        });
        mockErasePendingAudio.mockResolvedValue([]);
        try {
          await useTranscriptStore.getState().deleteTranscript('t1');
          expect(useTranscriptStore.getState().error).toMatch(/could not be confirmed erased/);
          expect(useTranscriptStore.getState().erasureNotice).toBeTruthy();
        } finally {
          mockTakeCancel.mockReset();
        }
      });
    });

    it('cancels the unfinished comparison and removes its placeholder when the cloud tombstones the recording', async () => {
      await asIos(async () => {
        useTranscriptStore.setState({
          transcripts: [{ ...appRecording(), cloudId: 'c1' } as Transcript, placeholder()],
          isLoaded: true,
        });
        owner.live.push(takeId);
        mockTakeCancel.mockClear();
        let persisted: Transcript[] | undefined;
        mockSaveTranscripts.mockImplementation(async (rows: Transcript[]) => {
          persisted = rows;
        });
        await useTranscriptStore.getState().applySyncedTranscriptions([
          {
            id: 'c1',
            deleted_at: '2026-01-01T00:00:00Z',
          } as never,
        ]);
        expect(mockTakeCancel).toHaveBeenCalledWith(takeId);
        expect(persisted).toEqual([]);
        expect(useTranscriptStore.getState().transcripts).toEqual([]);
      });
    });

    it('does not call a tombstone erasure confirmed when the comparison take could not be cancelled', async () => {
      await asIos(async () => {
        useTranscriptStore.setState({
          transcripts: [{ ...appRecording(), cloudId: 'c1' } as Transcript, placeholder()],
          isLoaded: true,
        });
        owner.live.push(takeId);
        mockTakeCancel.mockImplementation(() => {
          throw new Error('owner refused');
        });
        mockErasePendingAudio.mockResolvedValue([]);
        try {
          await useTranscriptStore
            .getState()
            .applySyncedTranscriptions([{ id: 'c1', deleted_at: '2026-01-01T00:00:00Z' } as never]);
          expect(useTranscriptStore.getState().erasureNotice).toBeTruthy();
        } finally {
          mockTakeCancel.mockReset();
        }
      });
    });

    it('surfaces a refused erasure of the deleted recording and retries it when History next loads', async () => {
      await asIos(async () => {
        useTranscriptStore.setState({ transcripts: [appRecording()], isLoaded: true });
        mockErasePendingAudio.mockResolvedValueOnce(['kept-t1.m4a']);
        await useTranscriptStore.getState().deleteTranscript('t1');
        expect(useTranscriptStore.getState().error).toMatch(/could not be confirmed erased/);
        expect(useTranscriptStore.getState().erasureNotice).toMatch(
          /could not be removed or confirmed erased/,
        );
        mockErasePendingAudio.mockClear();
        mockGetTranscripts.mockResolvedValue([]);
        useTranscriptStore.setState({ isLoaded: false });
        await useTranscriptStore.getState().loadTranscripts();
        expect(mockErasePendingAudio).toHaveBeenCalledTimes(1);
        expect(useTranscriptStore.getState().erasureNotice).toBeNull();
      });
    });

    it('removes the cancelled comparison row from persisted History when History loads', async () => {
      useTranscriptStore.setState({ transcripts: [], isLoaded: false });
      mockGetTranscripts.mockResolvedValue([placeholder()]);
      owner.live.push(takeId);
      owner.contexts.set(
        takeId,
        jest
          .requireActual<
            typeof import('@/lib/nativeKeyboardContext')
          >('@/lib/nativeKeyboardContext')
          .encodeNativeAppContext({
            route: { provider: 'cloud' },
            language: null,
            localModel: null,
            cleanupEnabled: true,
            usageIdentity: null,
          }),
      );
      mockSaveTranscripts.mockClear();
      mockErasePendingAudio.mockClear();
      await useTranscriptStore.getState().loadTranscripts();
      expect(mockSaveTranscripts).toHaveBeenCalledWith([]);
      expect(mockSaveTranscripts.mock.invocationCallOrder[0]).toBeLessThan(
        mockErasePendingAudio.mock.invocationCallOrder[0],
      );
    });

    it('refuses Retry of an unfinished comparison and sends nothing', async () => {
      useTranscriptStore.setState({ transcripts: [placeholder()], isLoaded: true });
      await expect(useTranscriptStore.getState().retryTranscript(takeId)).rejects.toThrow(
        'was deleted',
      );
      expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    });
  });

  it('leaves a saved comparison alone when its recording is deleted', async () => {
    const id = 'job-1-compare-1731000000000';
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    mockGetTranscripts.mockResolvedValue([
      {
        id,
        jobId: id,
        text: 'We met Monday.',
        status: 'completed',
        createdAt: 1731000000000,
        updatedAt: 1731000000000,
        provider: 'cloud',
        takeTracked: true,
        takeWinnerVersion: 'w-1',
        retryCount: 0,
      },
    ]);
    owner.contexts.set(
      id,
      jest
        .requireActual<typeof import('@/lib/nativeKeyboardContext')>('@/lib/nativeKeyboardContext')
        .encodeNativeAppContext({
          route: { provider: 'cloud' },
          language: null,
          localModel: null,
          cleanupEnabled: true,
          usageIdentity: null,
        }),
    );
    owner.live.push(id);
    owner.winners.set(id, {
      ordinal: 0,
      version: 'w-1',
      silent: false,
      historyAcknowledged: true,
      payload: '{}',
    });
    const cancel = jest.fn();
    (
      jest.requireMock('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: Record<string, unknown> };
      }
    ).AppGroupStorage.takeAuthority.cancel = cancel;
    await useTranscriptStore.getState().loadTranscripts();
    expect(cancel).not.toHaveBeenCalled();
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual([id]);
  });

  it('does not let a failed comparison row carry a recovery past its deleted recording at restart', async () => {
    const id = 'job-1-compare-1731000000000';
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    mockGetTranscripts.mockResolvedValue([
      failedTranscript({ id, jobId: id, requestContext: 'recording', takeTracked: true }),
    ]);
    owner.contexts.set(
      id,
      jest
        .requireActual<typeof import('@/lib/nativeKeyboardContext')>('@/lib/nativeKeyboardContext')
        .encodeNativeAppContext({
          route: { provider: 'cloud' },
          language: null,
          localModel: null,
          cleanupEnabled: true,
          usageIdentity: null,
        }),
    );
    owner.live.push(id);
    owner.winners.set(id, {
      ordinal: 0,
      version: 'w-1',
      silent: false,
      historyAcknowledged: false,
      payload: '{}',
    });
    const cancel = jest.fn();
    (
      jest.requireMock('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: Record<string, unknown> };
      }
    ).AppGroupStorage.takeAuthority.cancel = cancel;
    await useTranscriptStore.getState().loadTranscripts();
    expect(cancel).toHaveBeenCalledWith(id);
    expect(
      useTranscriptStore.getState().transcripts.filter((row) => row.status === 'completed'),
    ).toEqual([]);
  });

  it('does not publish a recovery that began before its recording was deleted', async () => {
    const id = 'job-1-compare-1731000000000';
    useTranscriptStore.setState({
      isLoaded: true,
      transcripts: [
        failedTranscript({ id, jobId: id, requestContext: 'recording', takeTracked: true }),
      ],
    });
    owner.contexts.set(
      id,
      jest
        .requireActual<typeof import('@/lib/nativeKeyboardContext')>('@/lib/nativeKeyboardContext')
        .encodeNativeAppContext({
          route: { provider: 'cloud' },
          language: null,
          localModel: null,
          cleanupEnabled: true,
          usageIdentity: null,
        }),
    );
    owner.live.push(id);
    owner.winners.set(id, {
      ordinal: 0,
      version: 'w-1',
      silent: false,
      historyAcknowledged: false,
      payload: '{}',
    });
    const cancel = jest.fn();
    (
      jest.requireMock('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: Record<string, unknown> };
      }
    ).AppGroupStorage.takeAuthority.cancel = cancel;
    await expect(useTranscriptStore.getState().saveTakeWinner(id)).resolves.toBe(false);
    expect(cancel).toHaveBeenCalledWith(id);
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
  });

  it('writes no row when Clear removed the recording while the comparison was running', async () => {
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    mockTranscribeAndCleanup.mockImplementationOnce(async () => {
      useTranscriptStore.setState({ transcripts: [] });
      return {
        text: 'We met Monday.',
        originalText: 'we met monday',
        cleanupApplied: true,
        fusedCleanup: false,
        transcription: {
          text: 'We met Monday.',
          provider: 'cloud',
          duration: 2,
          guardedTransferIds: ['transfer-1'],
        },
      };
    });
    await useTranscriptStore
      .getState()
      .retryTranscript('t1', { profileId: 'online' })
      .catch(() => undefined);
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockLogTranscriptionCompleted).not.toHaveBeenCalled();
  });

  it('never sends a Local Mode recording through any profile, hybrid included', async () => {
    mockProcessingModeState.activeMode = 'private';
    useTranscriptStore.setState({ transcripts: [appRecording()] });
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'hybrid' }),
    ).rejects.toThrow('unavailable in Local Mode');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('refuses an online profile for a take that stayed on this iPhone', async () => {
    useTranscriptStore.setState({
      transcripts: [failedTranscript({ requestContext: 'recording', localOnly: true })],
    });
    await expect(
      useTranscriptStore.getState().retryTranscript('t1', { profileId: 'online' }),
    ).rejects.toThrow('stays on this iPhone');
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });
  // OPEN-71 finding 3: a settled take keeps its row; the rerun is a second, separate result.
  describe('a settled take whose audio the kept-audio index holds', () => {
    const KEPT_URI = 'file://kept/t1.m4a';
    const settledTake = (): Transcript => ({
      ...appRecording(),
      status: 'completed',
      text: 'Original words.',
      errorMessage: undefined,
      audioUrl: undefined,
      takeTracked: true,
      takeWinnerVersion: 'v1',
    });
    const keep = (): void => {
      mockLoadKeptTakeAudio.mockReturnValue([
        { id: 't1', uri: KEPT_URI, expiresAt: Date.now() + 60_000 },
      ]);
    };

    it('adds its own row from the kept copy and leaves the take row, the owner and the copy alone', async () => {
      keep();
      const original = settledTake();
      useTranscriptStore.setState({ transcripts: [original] });
      mockTranscriptAudioExists.mockResolvedValue(true);
      mockTranscribeAndCleanup.mockResolvedValueOnce({
        text: 'We met Monday.',
        originalText: 'we met monday',
        cleanupApplied: true,
        fusedCleanup: false,
        transcription: { text: 'We met Monday.', provider: 'local', duration: 2 },
      });
      const added = await useTranscriptStore
        .getState()
        .retryTranscript('t1', { profileId: 'offline' });
      expect(mockRetryNativeKeyboardTake).not.toHaveBeenCalled();
      // An on-device run reads the kept copy, converting it to WAV.
      expect(mockTranscodeToWav).toHaveBeenCalledWith(KEPT_URI);
      expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'local' }),
        expect.anything(),
      );
      const rows = useTranscriptStore.getState().transcripts;
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.id === 't1')).toEqual(original);
      expect(added.id).not.toBe('t1');
      // The comparison is a take of its own under the owner; the original take is never touched.
      expect(added.id).toMatch(/^job-1-compare-\d+$/);
      expect(added.takeTracked).toBe(true);
      expect(owner.created).toEqual([added.id]);
      expect(mockDeleteManagedTranscriptAudio).not.toHaveBeenCalled();
    });

    it('refuses once the kept copy is gone, sending nothing and leaving the row as it was', async () => {
      mockLoadKeptTakeAudio.mockReturnValue([]);
      const original = settledTake();
      useTranscriptStore.setState({ transcripts: [original] });
      await expect(
        useTranscriptStore.getState().retryTranscript('t1', { profileId: 'offline' }),
      ).rejects.toThrow('no longer kept');
      expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
      expect(mockRetryNativeKeyboardTake).not.toHaveBeenCalled();
      expect(useTranscriptStore.getState().transcripts).toEqual([original]);
    });

    it('lists only the profiles that may run it: none without a copy, Offline only when it stayed local', () => {
      const { eligibleTryWithProfiles } =
        jest.requireActual<typeof import('@/lib/tryWithProfiles')>('@/lib/tryWithProfiles');
      mockLoadKeptTakeAudio.mockReturnValue([]);
      expect(eligibleTryWithProfiles(settledTake())).toEqual([]);
      keep();
      const names = (row: Transcript): string[] =>
        eligibleTryWithProfiles(row).map((profile) => profile.id);
      expect(names({ ...settledTake(), localOnly: true })).toEqual(['offline']);
      expect(names(settledTake())).toContain('hybrid');
      mockProcessingModeState.activeMode = 'private';
      expect(names(settledTake())).toEqual([]);
    });
  });
});
