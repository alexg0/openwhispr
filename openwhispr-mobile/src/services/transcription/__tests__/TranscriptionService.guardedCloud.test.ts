import * as FileSystem from 'expo-file-system/legacy';
import { AudioTools } from '../../../../modules/audio-tools/src';
import { AppGroupStorage } from '../../../../modules/app-group-storage/src';
import { BackgroundUploader } from '../../../../modules/background-uploader/src';
import { TranscriptionService } from '../TranscriptionService';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.2.1' } },
}));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
const mockAuthState = {
  sessionCookie: 'test-session-cookie',
  user: { id: 'user-42', isAnonymous: false },
};
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => mockAuthState },
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(),
  uploadAsync: jest.fn(),
  deleteAsync: jest.fn(async () => {}),
  FileSystemUploadType: { MULTIPART: 1 },
  FileSystemSessionType: { FOREGROUND: 0 },
}));
jest.mock('../LocalWhisperService', () => ({ LocalWhisperService: {} }));
jest.mock('../LocalTranscriptionService', () => ({ LocalTranscriptionService: {} }));
jest.mock('@/lib/dictationHints', () => ({
  buildDictationHintTiers: () => [[], [], []],
  buildLlmDictionary: () => ({ personal: [], shared: [] }),
  isDictationContext: () => true,
}));
jest.mock('@/lib/cleanupTranscript', () => ({
  CLEANUP_TIMEOUT_MS: 30000,
  cleanupTranscript: jest.fn(async (text: string) => text),
}));
jest.mock('@/lib/inferenceRouting', () => ({
  snapshotTextInference: () => ({}),
  resolveMobileProviderRoute: jest.fn(async () => ({ providerId: 'openai', modelId: 'whisper-1' })),
}));
jest.mock('@/lib/speechHints', () => ({
  getSpeechPrompt: () => '',
  providerSpeechHints: () => ({}),
  uploadHints: () => ({}),
}));
jest.mock('@/services/providers/ProviderExecution', () => ({ transcribeWithProvider: jest.fn() }));
jest.mock('@/lib/keyboardInferenceRoute', () => ({ clearKeyboardProviderRecovery: jest.fn() }));
jest.mock('@/lib/providerJobActivity', () => ({
  withActiveProviderJob: (_: unknown, run: () => unknown) => run(),
}));
jest.mock('@/lib/accountAccess', () => ({ requiresRealAccount: () => false }));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: { cleanupEnabled: true } }) },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => undefined,
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/lib/uuid', () => ({ randomUUID: jest.fn() }));
jest.mock('../../../../modules/background-uploader/src', () => ({
  BackgroundUploader: { isAvailable: jest.fn(), upload: jest.fn() },
}));
jest.mock('../../../../modules/audio-tools/src', () => ({
  AudioTools: {
    isAvailable: () => true,
    splitToChunks: jest.fn(),
    splitOggOpus: jest.fn(),
    cleanup: jest.fn(),
  },
}));
jest.mock('../../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    takeAuthority: {
      declareUnits: jest.fn(),
      replaceManifestAfterFallback: jest.fn(),
      bindProvider: jest.fn(),
      classifyProvider: jest.fn(),
    },
    convertRecordingToWav: jest.fn(),
    setItem: jest.fn(),
  },
  APP_GROUP_KEYS: {},
}));

const { randomUUID } = jest.requireMock('@/lib/uuid');
const { transcribeWithProvider } = jest.requireMock('@/services/providers/ProviderExecution');
const { clearKeyboardProviderRecovery } = jest.requireMock('@/lib/keyboardInferenceRoute');
const guardedTake = { takeId: 'keyboard-take-42', attempt: 1 };
const request = {
  audioUri: 'file:///recording.wav',
  provider: 'cloud' as const,
  requestContext: 'keyboard' as const,
  clientTranscriptionId: 'recording-42',
  guardedTake,
};
const response = { status: 200, body: JSON.stringify({ text: 'Hello world.' }) };

it('refuses a guarded retry before uploading under a different account', async () => {
  await expect(
    TranscriptionService.transcribe({
      ...request,
      guardedTake: { ...guardedTake, usageIdentity: { userId: 'user-43', isAnonymous: false } },
    }),
  ).rejects.toThrow('account that recorded');
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthState.user.id = 'user-42';
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(true);
  jest.mocked(BackgroundUploader.upload).mockResolvedValue(response);
  randomUUID.mockReset().mockReturnValueOnce('transfer-0').mockReturnValueOnce('transfer-1');
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({
    exists: true,
    isDirectory: false,
    uri: request.audioUri,
    size: 1024,
    modificationTime: 0,
  });
});

it('rechecks the captured account after own-key preparation', async () => {
  transcribeWithProvider.mockImplementationOnce(
    async ({ verifyIdentity }: { verifyIdentity: () => void }) => {
      mockAuthState.user.id = 'user-43';
      verifyIdentity();
      return { text: 'Hello world.', duration: 1 };
    },
  );
  await expect(
    TranscriptionService.transcribe({
      ...request,
      provider: 'byok',
      guardedTake: { ...guardedTake, usageIdentity: { userId: 'user-42', isAnonymous: false } },
    }),
  ).rejects.toThrow('account that recorded');
});

it('routes a guarded own-key recording through the declared native transfer', async () => {
  transcribeWithProvider.mockResolvedValueOnce({ text: 'Hello world.', duration: 1 });
  const result = await TranscriptionService.transcribe({ ...request, provider: 'byok' });
  expect(result.text).toBe('Hello world.');
  expect(result.guardedTransferIds).toEqual(['transfer-0']);
  expect(AppGroupStorage.takeAuthority.bindProvider).toHaveBeenCalledWith(
    'keyboard-take-42',
    1,
    'byok',
  );
  expect(AppGroupStorage.takeAuthority.declareUnits).toHaveBeenCalledWith('keyboard-take-42', 1, [
    'whole',
  ]);
  expect(transcribeWithProvider).toHaveBeenCalledWith(
    expect.objectContaining({
      guardedTake: { ...guardedTake, transferId: 'transfer-0', unit: 'whole' },
      audioUri: request.audioUri,
      routeSnapshot: expect.stringContaining('keyboard-take-42'),
    }),
  );
  expect(
    jest.mocked(AppGroupStorage.takeAuthority.bindProvider).mock.invocationCallOrder[0],
  ).toBeLessThan(transcribeWithProvider.mock.invocationCallOrder[0]);
  expect(
    jest.mocked(AppGroupStorage.takeAuthority.declareUnits).mock.invocationCallOrder[0],
  ).toBeLessThan(transcribeWithProvider.mock.invocationCallOrder[0]);
});

it('refuses a guarded provider job whose identity differs from its take', async () => {
  await expect(
    TranscriptionService.transcribe({ ...request, provider: 'byok', jobId: 'another-take' }),
  ).rejects.toThrow('Guarded provider take identity does not match its job.');
  expect(transcribeWithProvider).not.toHaveBeenCalled();
  expect(AppGroupStorage.takeAuthority.declareUnits).not.toHaveBeenCalled();
});

it('does not send a guarded provider fallback without a declared provider fallback route', async () => {
  await expect(
    TranscriptionService.transcribe({
      ...request,
      provider: 'byok',
      guardedTake: { ...guardedTake, fallbackSourceTransferId: 'transfer-previous' },
    }),
  ).rejects.toMatchObject({ code: 'BG_UPLOAD_GUARD_UNAVAILABLE' });
  expect(transcribeWithProvider).not.toHaveBeenCalled();
});

it('keeps guarded provider silence for native settlement rather than erasing recovery', async () => {
  transcribeWithProvider.mockRejectedValueOnce(
    Object.assign(new Error('No speech'), { code: 'NO_SPEECH' }),
  );
  jest.mocked(AppGroupStorage.takeAuthority.classifyProvider).mockReturnValueOnce('silence');
  await expect(
    TranscriptionService.transcribe({ ...request, provider: 'byok' }),
  ).rejects.toMatchObject({
    code: 'GUARDED_PROVIDER_COMPLETION',
    disposition: 'silence',
  });
  expect(AppGroupStorage.takeAuthority.classifyProvider).toHaveBeenCalledWith(
    'keyboard-take-42',
    1,
  );
  expect(clearKeyboardProviderRecovery).not.toHaveBeenCalled();
});

it('keeps an unclassified guarded provider completion without declaring it silent', async () => {
  transcribeWithProvider.mockRejectedValueOnce(
    Object.assign(new Error('No speech'), { code: 'NO_SPEECH' }),
  );
  jest.mocked(AppGroupStorage.takeAuthority.classifyProvider).mockReturnValueOnce('unclassified');
  await expect(
    TranscriptionService.transcribe({ ...request, provider: 'byok' }),
  ).rejects.toMatchObject({
    code: 'GUARDED_PROVIDER_COMPLETION',
    disposition: 'unclassified',
  });
  expect(clearKeyboardProviderRecovery).not.toHaveBeenCalled();
});

it('does not send a guarded provider recording without a transfer identity', async () => {
  randomUUID.mockReset().mockReturnValueOnce(null);
  await expect(TranscriptionService.transcribe({ ...request, provider: 'byok' })).rejects.toThrow(
    'Guarded transfer identity is unavailable.',
  );
  expect(transcribeWithProvider).not.toHaveBeenCalled();
  expect(AppGroupStorage.takeAuthority.declareUnits).not.toHaveBeenCalled();
});

it('declares the whole take before routing a small keyboard upload through native admission', async () => {
  const result = await TranscriptionService.transcribe(request);
  expect(result.text).toBe('Hello world.');
  expect(result.guardedTransferIds).toEqual(['transfer-0']);
  expect(AppGroupStorage.takeAuthority.declareUnits).toHaveBeenCalledWith('keyboard-take-42', 1, [
    'whole',
  ]);
  expect(BackgroundUploader.upload).toHaveBeenCalledWith(
    expect.objectContaining({
      guardedTake: { ...guardedTake, transferId: 'transfer-0', unit: 'whole' },
      guardedPurpose: 'cloudTranscribe',
    }),
  );
  expect(
    jest.mocked(AppGroupStorage.takeAuthority.declareUnits).mock.invocationCallOrder[0],
  ).toBeLessThan(jest.mocked(BackgroundUploader.upload).mock.invocationCallOrder[0]);
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('declares the complete chunk manifest and gives each native transfer its own identity', async () => {
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({
    exists: true,
    isDirectory: false,
    uri: request.audioUri,
    size: 8 * 1024 * 1024,
    modificationTime: 0,
  });
  jest.mocked(AudioTools.splitToChunks).mockResolvedValue({
    chunks: ['file:///chunk-0.wav', 'file:///chunk-1.wav'],
    durationMs: 120000,
  });
  const result = await TranscriptionService.transcribe(request);
  expect(result.text).toContain('Hello world.');
  expect(result.guardedTransferIds).toEqual(['transfer-0', 'transfer-1']);
  expect(AppGroupStorage.takeAuthority.declareUnits).toHaveBeenCalledWith('keyboard-take-42', 1, [
    'chunk-0',
    'chunk-1',
  ]);
  const transfers = jest
    .mocked(BackgroundUploader.upload)
    .mock.calls.map(([options]) => options.guardedTake);
  expect(transfers).toEqual([
    { ...guardedTake, transferId: 'transfer-0', unit: 'chunk-0' },
    { ...guardedTake, transferId: 'transfer-1', unit: 'chunk-1' },
  ]);
  expect(
    jest.mocked(BackgroundUploader.upload).mock.calls.map(([options]) => options.guardedPurpose),
  ).toEqual(['cloudTranscribe', 'cloudTranscribe']);
  expect(
    jest.mocked(AppGroupStorage.takeAuthority.declareUnits).mock.invocationCallOrder[0],
  ).toBeLessThan(jest.mocked(BackgroundUploader.upload).mock.invocationCallOrder[0]);
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('assigns a new transfer identity to a transient upload retry', async () => {
  jest.useFakeTimers();
  try {
    jest
      .mocked(BackgroundUploader.upload)
      .mockResolvedValueOnce({ status: 503, body: '{"error":"Service unavailable"}' })
      .mockResolvedValueOnce(response);
    const result = TranscriptionService.transcribe(request);
    await jest.runAllTimersAsync();
    const completed = await result;
    expect(completed.text).toBe('Hello world.');
    expect(completed.guardedTransferIds).toEqual(['transfer-1']);
    expect(
      jest
        .mocked(BackgroundUploader.upload)
        .mock.calls.map(([options]) => options.guardedTake?.transferId),
    ).toEqual(['transfer-0', 'transfer-1']);
  } finally {
    jest.useRealTimers();
  }
});

it('replans a rejected compressed keyboard upload using its exact native transfer identity', async () => {
  jest
    .mocked(BackgroundUploader.upload)
    .mockResolvedValueOnce({ status: 400, body: '{"error":"Unsupported audio format"}' })
    .mockResolvedValueOnce(response);
  jest.mocked(AppGroupStorage.convertRecordingToWav).mockResolvedValue({
    fileUri: 'file:///converted.wav',
    fileName: 'converted.wav',
    mimeType: 'audio/wav',
    fileSizeBytes: 1024,
  });
  const result = await TranscriptionService.transcribe({
    ...request,
    audioUri: 'file:///recording.m4a',
  });
  expect(result.text).toBe('Hello world.');
  expect(AppGroupStorage.takeAuthority.replaceManifestAfterFallback).toHaveBeenCalledWith(
    'keyboard-take-42',
    1,
    'transfer-0',
    ['whole'],
  );
  expect(jest.mocked(BackgroundUploader.upload).mock.calls[1][0].guardedTake).toEqual({
    ...guardedTake,
    transferId: 'transfer-1',
    unit: 'whole',
  });
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('does not send the WAV fallback when native replanning refuses it', async () => {
  jest.mocked(BackgroundUploader.upload).mockResolvedValueOnce({
    status: 400,
    body: '{"error":"Unsupported audio format"}',
  });
  jest.mocked(AppGroupStorage.convertRecordingToWav).mockResolvedValue({
    fileUri: 'file:///converted.wav',
    fileName: 'converted.wav',
    mimeType: 'audio/wav',
    fileSizeBytes: 1024,
  });
  jest
    .mocked(AppGroupStorage.takeAuthority.replaceManifestAfterFallback)
    .mockImplementationOnce(() => {
      throw new Error('Take is covered by Clear');
    });
  await expect(
    TranscriptionService.transcribe({ ...request, audioUri: 'file:///recording.m4a' }),
  ).rejects.toThrow('Take is covered by Clear');
  expect(BackgroundUploader.upload).toHaveBeenCalledTimes(1);
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('replans a rejected chunk only after its concurrent worker has settled', async () => {
  let finishSecond!: (value: typeof response) => void;
  let markSecondStarted!: () => void;
  let markRejectionRead!: () => void;
  const second = new Promise<typeof response>((resolve) => {
    finishSecond = resolve;
  });
  const secondStarted = new Promise<void>((resolve) => {
    markSecondStarted = resolve;
  });
  const rejectionRead = new Promise<void>((resolve) => {
    markRejectionRead = resolve;
  });
  jest.mocked(FileSystem.getInfoAsync).mockImplementation(async (uri) => ({
    exists: true,
    isDirectory: false,
    uri,
    size: uri.includes('converted') ? 1024 : 8 * 1024 * 1024,
    modificationTime: 0,
  }));
  jest.mocked(AudioTools.splitToChunks).mockResolvedValue({
    chunks: ['file:///chunk-0.wav', 'file:///chunk-1.wav'],
    durationMs: 120000,
  });
  randomUUID.mockReturnValueOnce('transfer-2');
  jest
    .mocked(BackgroundUploader.upload)
    .mockResolvedValueOnce({
      status: 400,
      get body() {
        markRejectionRead();
        return '{"error":"Unsupported audio format"}';
      },
    })
    .mockImplementationOnce(() => {
      markSecondStarted();
      return second;
    })
    .mockResolvedValueOnce(response);
  jest.mocked(AppGroupStorage.convertRecordingToWav).mockResolvedValue({
    fileUri: 'file:///converted.wav',
    fileName: 'converted.wav',
    mimeType: 'audio/wav',
    fileSizeBytes: 1024,
  });
  const result = TranscriptionService.transcribe({ ...request, audioUri: 'file:///recording.m4a' });
  await Promise.all([secondStarted, rejectionRead]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(AppGroupStorage.takeAuthority.replaceManifestAfterFallback).not.toHaveBeenCalled();
  finishSecond(response);
  expect((await result).text).toBe('Hello world.');
  expect(AppGroupStorage.takeAuthority.replaceManifestAfterFallback).toHaveBeenCalledWith(
    'keyboard-take-42',
    1,
    'transfer-0',
    ['whole'],
  );
  expect(jest.mocked(BackgroundUploader.upload).mock.calls[2][0].guardedTake).toEqual({
    ...guardedTake,
    transferId: 'transfer-2',
    unit: 'whole',
  });
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('refuses a whole upload when it cannot create a guarded transfer identity', async () => {
  randomUUID.mockReset().mockReturnValue('');
  await expect(TranscriptionService.transcribe(request)).rejects.toThrow(
    'Guarded transfer identity is unavailable.',
  );
  expect(randomUUID).toHaveBeenCalledTimes(1);
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('refuses chunk uploads when it cannot create a guarded transfer identity', async () => {
  randomUUID.mockReset().mockReturnValue('');
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({
    exists: true,
    isDirectory: false,
    uri: request.audioUri,
    size: 8 * 1024 * 1024,
    modificationTime: 0,
  });
  jest.mocked(AudioTools.splitToChunks).mockResolvedValue({
    chunks: ['file:///chunk-0.wav', 'file:///chunk-1.wav'],
    durationMs: 120000,
  });
  await expect(TranscriptionService.transcribe(request)).rejects.toThrow(
    'Guarded transfer identity is unavailable.',
  );
  expect(randomUUID).toHaveBeenCalledTimes(2);
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('does not bypass a refused own-key provider admission', async () => {
  transcribeWithProvider.mockRejectedValueOnce(
    Object.assign(new Error('Admission denied'), { code: 'PROVIDER_ADMISSION_DENIED' }),
  );
  await expect(
    TranscriptionService.transcribe({ ...request, provider: 'byok' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ADMISSION_DENIED' });
  expect(transcribeWithProvider).toHaveBeenCalledWith(
    expect.objectContaining({
      guardedTake: expect.objectContaining({ takeId: 'keyboard-take-42' }),
    }),
  );
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('refuses an explicitly empty fallback source rather than declaring an initial manifest', async () => {
  await expect(
    TranscriptionService.transcribe({
      ...request,
      guardedTake: { ...guardedTake, fallbackSourceTransferId: '' },
    }),
  ).rejects.toThrow('Guarded fallback has no rejected transfer identity.');
  expect(AppGroupStorage.takeAuthority.declareUnits).not.toHaveBeenCalled();
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
});

it('refuses a guarded fallback when the failed upload has no exact transfer identity', () => {
  expect(() =>
    TranscriptionService.withGuardedFallbackSource(request, new Error('Unsupported audio format')),
  ).toThrow('Guarded fallback has no rejected transfer identity.');
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
});

it('does not fall back to an unguarded upload when native admission is unavailable', async () => {
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(false);
  await expect(TranscriptionService.transcribe(request)).rejects.toMatchObject({
    code: 'BG_UPLOAD_GUARD_UNAVAILABLE',
  });
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('carries the rejected fused upload identity into the serial pipeline fallback', async () => {
  jest
    .mocked(BackgroundUploader.upload)
    .mockResolvedValueOnce({ status: 501, body: '{"error":"Not implemented"}' })
    .mockResolvedValueOnce(response);
  const result = await transcribeAndCleanup({
    ...request,
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
  expect(result.text).toBe('Hello world.');
  expect(
    jest.mocked(BackgroundUploader.upload).mock.calls.map(([options]) => options.guardedPurpose),
  ).toEqual(['cloudFused', 'cloudTranscribe']);
  expect(AppGroupStorage.takeAuthority.replaceManifestAfterFallback).toHaveBeenCalledWith(
    'keyboard-take-42',
    1,
    'transfer-0',
    ['whole'],
  );
  expect(jest.mocked(BackgroundUploader.upload).mock.calls[1][0].guardedTake).toEqual({
    ...guardedTake,
    transferId: 'transfer-1',
    unit: 'whole',
  });
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});
