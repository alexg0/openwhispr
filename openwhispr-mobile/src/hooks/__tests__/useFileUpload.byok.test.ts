import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockGetDocumentAsync = jest.fn();
const mockGetInfoAsync = jest.fn();
const mockSnapshotTranscriptionJob = jest.fn();
const mockTranscribeAndCleanup = jest.fn();
const mockRetainTranscriptAudio = jest.fn();
const mockAddTranscript = jest.fn();
const mockAddFailedTranscript = jest.fn();
let mockWinner: any = null;
let mockContext = '';
let mockUser: { id: string; isAnonymous: boolean } | null = null;
let mockRows: any[] = [];
let mockLocalModelMissing = false;
const mockAuthority = {
  createFileTake: jest.fn((_id: string, context: string) => {
    mockContext = context;
    return 1;
  }),
  readContext: jest.fn(() => mockContext),
  readAudio: jest.fn(() => 'file://docs/transcript-audio/upload-1.m4a'),
  registerRetryWithContext: jest.fn(() => 1),
  retainAudio: jest.fn(async () => 'file://docs/transcript-audio/upload-1.m4a'),
  bindProvider: jest.fn(),
  classifyCloud: jest.fn(() => 'failure'),
  recordVerdict: jest.fn(
    (_id: string, ordinal: number, verdict: { kind: string; payload: string }) => {
      if (verdict.kind === 'success')
        mockWinner = {
          ordinal,
          version: 'winner-1',
          silent: false,
          historyAcknowledged: false,
          payload: verdict.payload,
        };
      return mockWinner?.ordinal ?? null;
    },
  ),
  recordRecoveredSuccess: jest.fn(
    (_id: string, ordinal: number, _transfers: string[], payload: string) => {
      mockWinner = {
        ordinal,
        version: 'winner-1',
        payload,
        silent: false,
        historyAcknowledged: false,
      };
      return ordinal;
    },
  ),
  readWinner: jest.fn(() => mockWinner),
  copyAppInitial: jest.fn(async () => true),
  claimAppDelivery: jest.fn(),
  cancel: jest.fn(),
};
const mockErasePendingVerifiedAudio = jest.fn(async () => []);
jest.mock('../../lib/erasePendingVerifiedAudio', () => ({
  erasePendingVerifiedAudio: () => mockErasePendingVerifiedAudio(),
}));
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    get takeAuthority() {
      return mockAuthority;
    },
  },
}));
jest.mock('../../lib/productEvents', () => ({
  captureDictationContext: () => ({
    identity: mockUser ? { userId: mockUser.id, isAnonymous: mockUser.isAnonymous } : null,
  }),
}));
jest.mock('../../store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ isInitialized: true, user: mockUser }) },
}));
jest.mock('../../store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));

const mockAudioToolsAvailable = jest.fn(() => false);
const mockTranscodeToWav = jest.fn();
const mockAudioToolsCleanup = jest.fn(async (..._args: unknown[]) => undefined);
const mockIsOggOpus = jest.fn((..._args: unknown[]) => false);
const mockIsLocalModelMissingError = jest.fn((err: unknown) =>
  err instanceof Error ? /not available|please download/i.test(err.message) : false,
);
const mockLocalServiceAvailable = jest.fn(() => true);
const mockPickedLocalModel = jest.fn((..._args: unknown[]): unknown => undefined);
const mockLocalServiceReady = jest.fn(async (..._args: unknown[]) => true);
const mockDeleteManagedTranscriptAudio = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: unknown[]): unknown => mockGetDocumentAsync(...args),
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: (...args: unknown[]): unknown => mockGetInfoAsync(...args),
}));
jest.mock('../../../modules/audio-tools/src', () => ({
  AudioTools: {
    isAvailable: () => mockAudioToolsAvailable(),
    transcodeToWav: (...args: unknown[]): unknown => mockTranscodeToWav(...args),
    cleanup: (...args: unknown[]): unknown => mockAudioToolsCleanup(...args),
  },
}));
jest.mock('../../services/transcription/TranscriptionService', () => ({
  isOggOpus: (...args: unknown[]): unknown => mockIsOggOpus(...args),
  isLocalModelMissingError: (err: unknown): boolean =>
    mockLocalModelMissing || mockIsLocalModelMissingError(err),
}));
jest.mock('../../services/transcription/LocalTranscriptionService', () => ({
  LocalTranscriptionService: {
    isAvailable: () => mockLocalServiceAvailable(),
    isReadyForLanguage: (...args: unknown[]): unknown => mockLocalServiceReady(...args),
  },
}));
jest.mock('../../store/useTranscriptStore', () => ({
  createTranscriptId: () => 'upload-1',
  useTranscriptStore: Object.assign(
    (selector: (state: unknown) => unknown): unknown =>
      selector({ addTranscript: mockAddTranscript, addFailedTranscript: mockAddFailedTranscript }),
    {
      getState: () => ({
        transcripts: mockRows,
        saveTakeWinner: async () => {
          if (mockWinner) mockWinner.historyAcknowledged = true;
          return true;
        },
      }),
    },
  ),
}));
jest.mock('../../lib/inferenceRouting', () => ({
  snapshotTranscriptionJob: (scope: string): unknown => mockSnapshotTranscriptionJob(scope),
  snapshotTextInference: () => ({}),
  getPickedLocalModel: (...args: unknown[]): unknown => mockPickedLocalModel(...args),
}));
jest.mock('../../lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: (...args: unknown[]): unknown => mockTranscribeAndCleanup(...args),
}));
jest.mock('../../store/useConfigStore', () => ({
  useConfigStore: {
    getState: () => ({ config: { dictationLanguages: ['ru', 'en'], preferredLanguage: 'ru' } }),
  },
}));
jest.mock('../../lib/permissions', () => ({ isNoSpeechError: () => false }));
jest.mock('../../lib/transcriptAudio', () => ({
  retainTranscriptAudio: (...args: unknown[]): unknown => mockRetainTranscriptAudio(...args),
  deleteManagedTranscriptAudio: (...args: unknown[]): unknown =>
    mockDeleteManagedTranscriptAudio(...args),
}));

import { useFileUpload } from '../useFileUpload';

const byokRoute = {
  provider: 'byok',
  inferenceRoute: {
    mode: 'providers',
    scope: 'upload',
    providerId: 'openai',
    modelId: 'whisper-1',
    endpoint: 'https://api.openai.com/v1',
    credentialRef: 'provider.openai',
  },
};
const MB = 1024 * 1024;

function pick(asset: { name: string; mimeType?: string; size?: number }): void {
  mockGetDocumentAsync.mockResolvedValue({
    canceled: false,
    assets: [{ uri: `file://picked/${asset.name}`, ...asset }],
  });
}

async function upload(): Promise<{ error?: Error; onError: jest.Mock }> {
  const onError = jest.fn();
  const { result } = renderHook(() => useFileUpload({ onError }));
  let error: Error | undefined;
  await act(async () => {
    await result.current.pickAndTranscribeFile().catch((thrown: Error) => {
      error = thrown;
    });
  });
  return { error, onError };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.m4a');
  mockAuthority.readAudio.mockReturnValue('file://docs/transcript-audio/upload-1.m4a');
  mockAudioToolsAvailable.mockReturnValue(false);
  mockIsOggOpus.mockReturnValue(false);
  mockLocalServiceAvailable.mockReturnValue(true);
  mockLocalServiceReady.mockResolvedValue(true);
  mockPickedLocalModel.mockReturnValue(undefined);
  mockTranscodeToWav.mockResolvedValue({ uri: 'file://tmp/transcoded.wav', durationMs: 2_500 });
  mockWinner = null;
  mockContext = '';
  mockUser = null;
  mockRows = [];
  mockLocalModelMissing = false;
  mockAddFailedTranscript.mockImplementation(async (row) => {
    mockRows.push(row);
  });
  mockSnapshotTranscriptionJob.mockReturnValue(byokRoute);
  mockGetInfoAsync.mockResolvedValue({ exists: true, size: 1 * MB });
  mockRetainTranscriptAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.m4a');
  mockTranscribeAndCleanup.mockResolvedValue({
    text: 'hello',
    originalText: 'hello',
    transcription: { text: 'hello', provider: 'byok', guardedTransferIds: ['transfer-1'] },
  });
});

describe('provider uploads that the provider would reject', () => {
  it.each(['voice.aac', 'voice.opus', 'voice.oga'])(
    'refuses %s before creating a job',
    async (name) => {
      pick({ name, size: 1 * MB });
      const { error } = await upload();
      expect(error?.message).toBe(
        'Your provider accepts FLAC, MP3, MP4, M4A, OGG, WAV, or WEBM audio. Choose a file in one of those formats.',
      );
      expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
      expect(mockAddFailedTranscript).not.toHaveBeenCalled();
      expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    },
  );

  it('refuses a file over 25 MB whose size the picker did not report', async () => {
    pick({ name: 'long.m4a' });
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: 26 * MB });
    const { error } = await upload();
    expect(error?.message).toBe(
      'Your provider accepts audio files up to 25 MB. Choose a smaller file.',
    );
    expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
  });

  // Approved scope: a second dictation language leaves uploads and meetings as they were.
  it('hints the preferred language with a second dictation language picked', async () => {
    pick({ name: 'voice.m4a' });
    await upload();
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ requestContext: 'file', language: 'ru' }),
      expect.anything(),
    );
  });

  it('retains a selected file under its native take before sending and copies only its saved winner', async () => {
    pick({ name: 'voice.m4a' });
    const onComplete = jest.fn();
    const { result } = renderHook(() => useFileUpload({ onComplete }));
    await act(async () => {
      await result.current.pickAndTranscribeFile();
    });
    expect(mockAuthority.createFileTake).toHaveBeenCalledWith(
      'upload-1',
      expect.stringContaining('"source":"upload"'),
    );
    expect(mockAuthority.retainAudio).toHaveBeenCalledWith(
      'upload-1',
      'file://picked/voice.m4a',
      'm4a',
      true,
    );
    expect(mockAuthority.createFileTake.mock.invocationCallOrder[0]).toBeLessThan(
      mockAuthority.retainAudio.mock.invocationCallOrder[0],
    );
    expect(mockAuthority.retainAudio.mock.invocationCallOrder[0]).toBeLessThan(
      mockTranscribeAndCleanup.mock.invocationCallOrder[0],
    );
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        guardedTake: expect.objectContaining({ takeId: 'upload-1', attempt: 0 }),
      }),
      expect.anything(),
    );
    expect(mockAuthority.copyAppInitial).toHaveBeenCalledWith('upload-1', 'winner-1');
    expect(onComplete).toHaveBeenCalledWith('hello', { nativeCopied: true });
    expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });

  it('does not settle or copy a file when Clear wins during transcription', async () => {
    pick({ name: 'voice.m4a' });
    let finish!: (value: any) => void;
    let started!: () => void;
    const processing = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockTranscribeAndCleanup.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const onComplete = jest.fn();
    const { result } = renderHook(() => useFileUpload({ onComplete }));
    await act(async () => {
      const pending = result.current.pickAndTranscribeFile();
      await processing;
      mockContext = '';
      finish({
        text: 'hello',
        originalText: 'hello',
        transcription: { text: 'hello', provider: 'byok', guardedTransferIds: ['transfer-1'] },
      });
      await expect(pending).rejects.toThrow('no longer available');
    });
    expect(mockAuthority.recordVerdict).not.toHaveBeenCalled();
    expect(mockAuthority.copyAppInitial).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('does not settle or copy a file after the signed-in account changes', async () => {
    mockUser = { id: 'first-account', isAnonymous: false };
    pick({ name: 'voice.m4a' });
    let finish!: (value: any) => void;
    let started!: () => void;
    const processing = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockTranscribeAndCleanup.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const onComplete = jest.fn();
    const { result } = renderHook(() => useFileUpload({ onComplete }));
    await act(async () => {
      const pending = result.current.pickAndTranscribeFile();
      await processing;
      mockUser = { id: 'another-account', isAnonymous: false };
      finish({
        text: 'hello',
        originalText: 'hello',
        transcription: { text: 'hello', provider: 'byok', guardedTransferIds: ['transfer-1'] },
      });
      await expect(pending).rejects.toThrow('no longer available');
    });
    expect(mockAuthority.recordVerdict).not.toHaveBeenCalled();
    expect(mockAuthority.copyAppInitial).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('only retries a missing on-device model in Cloud after the offered action is chosen', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockLocalModelMissing = true;
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('The on-device model is missing.'));
    pick({ name: 'voice.m4a' });
    const onLocalModelMissing = jest.fn();
    const onComplete = jest.fn();
    const onError = jest.fn();
    const { result } = renderHook(() =>
      useFileUpload({ onLocalModelMissing, onComplete, onError }),
    );
    await act(async () => {
      await result.current.pickAndTranscribeFile();
    });
    expect(onLocalModelMissing).toHaveBeenCalledTimes(1);
    expect(mockAuthority.registerRetryWithContext).not.toHaveBeenCalled();
    expect(mockAuthority.copyAppInitial).not.toHaveBeenCalled();
    let finishRetry!: (value: any) => void;
    mockTranscribeAndCleanup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRetry = resolve;
        }),
    );
    await act(async () => {
      onLocalModelMissing.mock.calls[0][0]();
    });
    expect(result.current.isProcessing).toBe(true);
    await act(async () => {
      finishRetry({
        text: 'hello',
        originalText: 'hello',
        transcription: { text: 'hello', provider: 'cloud', guardedTransferIds: ['transfer-1'] },
      });
    });
    await waitFor(() => expect(result.current.isProcessing).toBe(false));
    await waitFor(() =>
      expect(mockAuthority.registerRetryWithContext).toHaveBeenCalledWith(
        'upload-1',
        expect.stringContaining('"cloudFallbackConsent":true'),
      ),
    );
    await waitFor(() =>
      expect(mockAuthority.recordRecoveredSuccess).toHaveBeenCalledWith(
        'upload-1',
        1,
        ['transfer-1'],
        expect.any(String),
      ),
    );
    expect(mockTranscribeAndCleanup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'cloud',
        requestContext: 'file',
        purpose: 'upload',
        guardedTake: expect.objectContaining({ takeId: 'upload-1', attempt: 1 }),
      }),
      expect.anything(),
    );
    expect(mockAuthority.copyAppInitial).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('sends a supported file within the limit to the provider', async () => {
    pick({ name: 'voice.m4a' });
    const { error } = await upload();
    expect(error).toBeUndefined();
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'byok', inferenceRoute: byokRoute.inferenceRoute }),
      expect.anything(),
    );
  });

  it('still lets OpenWhispr Cloud take AAC uploads', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'cloud' });
    pick({ name: 'voice.aac', size: 1 * MB });
    const { error } = await upload();
    expect(error).toBeUndefined();
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'cloud', requestContext: 'file', purpose: 'upload' }),
      expect.anything(),
    );
  });
});

describe('local Ogg-Opus uploads across iOS and Android/non-iOS', () => {
  it('transcodes WhatsApp .opus to WAV and passes .wav metadata on iOS (AudioTools available)', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockIsOggOpus.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.opus');
    pick({ name: 'AUDIO-2026-12-14-14-30-00.opus', mimeType: 'audio/opus', size: 1 * MB });

    const { error } = await upload();
    expect(error).toBeUndefined();
    expect(mockTranscodeToWav).toHaveBeenCalledWith('file://docs/transcript-audio/upload-1.opus');
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'local',
        audioUri: 'file://tmp/transcoded.wav',
        fileName: 'AUDIO-2026-12-14-14-30-00.wav',
        mimeType: 'audio/wav',
      }),
      expect.anything(),
    );
    expect(mockAudioToolsCleanup).toHaveBeenCalledWith(['file://tmp/transcoded.wav']);
  });

  it('refuses local Opus with device-neutral copy when AudioTools is unavailable (Android)', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(false);
    mockIsOggOpus.mockReturnValue(true);
    pick({ name: 'voice.oga', mimeType: 'audio/ogg; codecs=opus', size: 1 * MB });

    const { error } = await upload();
    expect(error?.message).toMatch(/on this device yet/i);
    expect(error?.message).not.toMatch(/iPhone/i);
    expect(mockRetainTranscriptAudio).not.toHaveBeenCalled();
    expect(mockTranscodeToWav).not.toHaveBeenCalled();
  });

  it('cleans up retained audio without saving a retryable row when non-Opus .ogg fails with AUDIO_UNSUPPORTED_OGG_CODEC', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockIsOggOpus.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockTranscodeToWav.mockRejectedValue(
      Object.assign(new Error('Only Opus audio inside Ogg containers is supported'), {
        code: 'AUDIO_UNSUPPORTED_OGG_CODEC',
      }),
    );
    pick({ name: 'vorbis.ogg', mimeType: 'audio/ogg', size: 1 * MB });

    const { error } = await upload();
    expect(error?.message).toMatch(/isn't Opus-encoded.*OpenWhispr Cloud/i);
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
    expect(mockAuthority.cancel).toHaveBeenCalledWith('upload-1');
    expect(mockErasePendingVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it('surfaces unreadable-audio error (not non-Opus Ogg) for corrupt .opus files', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockIsOggOpus.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockTranscodeToWav.mockRejectedValue(
      Object.assign(new Error('Invalid Ogg-Opus stream: Ogg page CRC mismatch'), {
        code: 'AUDIO_TRANSCODE_ERROR',
      }),
    );
    pick({ name: 'AUDIO-2026-12-14-14-30-00.opus', mimeType: 'audio/opus', size: 1 * MB });

    const { error } = await upload();
    expect(error?.message).toMatch(/Couldn't read this audio file/i);
    expect(error?.message).not.toMatch(/isn't Opus-encoded/i);
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
    expect(mockAuthority.cancel).toHaveBeenCalledWith('upload-1');
    expect(mockErasePendingVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it('cleans up temp and retained files without saving a failed row on zero-duration audio', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockTranscodeToWav.mockResolvedValue({ uri: 'file://tmp/empty.wav', durationMs: 0 });
    pick({ name: 'empty.opus', mimeType: 'audio/opus', size: 128 });

    const { error } = await upload();
    expect(error?.message).toMatch(/playable audio/i);
    expect(mockAudioToolsCleanup).toHaveBeenCalledWith(['file://tmp/empty.wav']);
    expect(mockAuthority.cancel).toHaveBeenCalledWith('upload-1');
    expect(mockErasePendingVerifiedAudio).toHaveBeenCalledTimes(1);
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
  });

  it('preserves retryable failed row with friendly copy on AUDIO_DISK_FULL_ERROR', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockTranscodeToWav.mockRejectedValue(
      Object.assign(new Error('No space left on device'), { code: 'AUDIO_DISK_FULL_ERROR' }),
    );
    pick({ name: 'long.opus', mimeType: 'audio/opus', size: 1 * MB });

    const { error } = await upload();
    expect(error?.message).toMatch(/storage space/i);
    expect(mockAddFailedTranscript).toHaveBeenCalledTimes(1);
    expect(mockAuthority.cancel).not.toHaveBeenCalled();
  });

  it('keeps a retryable failed row when a Cloud upload fails with an audio-chunk error', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'cloud' });
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockTranscribeAndCleanup.mockRejectedValue(
      Object.assign(new Error('chunk failed'), { code: 'AUDIO_CHUNK_ERROR' }),
    );
    pick({ name: 'long.m4a', mimeType: 'audio/m4a', size: 1 * MB });

    const { error } = await upload();
    expect(error?.message).toMatch(/Couldn't read this audio file/i);
    expect(mockAddFailedTranscript).toHaveBeenCalledTimes(1);
    expect(mockAuthority.cancel).not.toHaveBeenCalled();
    expect(mockErasePendingVerifiedAudio).not.toHaveBeenCalled();
  });

  it('checks local readiness against the model snapshotted with the request', async () => {
    // Only the request-time read sees the pick; a later live read would find none.
    mockPickedLocalModel.mockReturnValueOnce('whisper-base');
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockIsOggOpus.mockReturnValue(true);
    mockLocalServiceReady.mockResolvedValue(false);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    pick({ name: 'voice.opus', mimeType: 'audio/opus', size: 1 * MB });

    await upload();
    expect(mockLocalServiceReady).toHaveBeenCalledWith('whisper-base');
  });

  it('triggers onLocalModelMissing before transcoding and supports retryWithCloud', async () => {
    mockSnapshotTranscriptionJob.mockReturnValue({ provider: 'local' });
    mockAudioToolsAvailable.mockReturnValue(true);
    mockLocalServiceReady.mockResolvedValue(false);
    mockIsOggOpus.mockReturnValue(true);
    mockAuthority.retainAudio.mockResolvedValue('file://docs/transcript-audio/upload-1.ogg');
    mockAuthority.readAudio.mockReturnValue('file://docs/transcript-audio/upload-1.ogg');
    pick({ name: 'voice.opus', mimeType: 'audio/opus', size: 1 * MB });

    let retryWithCloud: (() => void) | undefined;
    const onLocalModelMissing = jest.fn((retry: () => void) => {
      retryWithCloud = retry;
    });
    const { result } = renderHook(() => useFileUpload({ onLocalModelMissing }));
    await act(async () => {
      await result.current.pickAndTranscribeFile();
    });

    expect(onLocalModelMissing).toHaveBeenCalledTimes(1);
    expect(mockTranscodeToWav).not.toHaveBeenCalled();
    expect(mockAddFailedTranscript).toHaveBeenCalledTimes(1);

    await act(async () => {
      await retryWithCloud?.();
    });
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'cloud',
        audioUri: 'file://docs/transcript-audio/upload-1.ogg',
      }),
      expect.anything(),
    );
    // The Cloud retry settles as the take's next attempt, never as a second History row.
    expect(mockAuthority.recordRecoveredSuccess).toHaveBeenCalledWith(
      'upload-1',
      expect.any(Number),
      expect.anything(),
      expect.stringContaining('"text"'),
    );
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });
});
