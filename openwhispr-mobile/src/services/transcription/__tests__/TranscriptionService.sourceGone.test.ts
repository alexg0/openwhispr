import * as FileSystem from 'expo-file-system/legacy';
import { AudioTools } from '../../../../modules/audio-tools/src';
import { AppGroupStorage } from '../../../../modules/app-group-storage/src';
import { BackgroundUploader } from '../../../../modules/background-uploader/src';
import { TranscriptionService } from '../TranscriptionService';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { importDictionaryCandidates } from '@/lib/dictionaryCandidates';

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
jest.mock('@/lib/dictionaryCandidates', () => ({ importDictionaryCandidates: jest.fn() }));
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
// Intent (OPEN-72, legacy Retry): a History row deleted while the request is still being prepared
// must reach no transport. The lifecycle check runs before preparation; this is the check at the send.
const request = {
  audioUri: 'file:///recording.wav',
  provider: 'cloud' as const,
  requestContext: 'recording' as const,
  clientTranscriptionId: 'recording-42',
};
let rowGone = false;

beforeEach(() => {
  jest.clearAllMocks();
  rowGone = false;
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(false);
  randomUUID.mockReset().mockReturnValue('transfer-0');
  // The row is deleted while the file is being inspected, after the request was admitted.
  jest.mocked(FileSystem.getInfoAsync).mockImplementation(async () => {
    rowGone = true;
    return {
      exists: true,
      isDirectory: false,
      uri: request.audioUri,
      size: 1024,
      modificationTime: 0,
    };
  });
  jest.mocked(FileSystem.uploadAsync).mockResolvedValue({
    status: 200,
    body: JSON.stringify({ text: 'Hello world.' }),
  } as never);
});

it('sends nothing to the Cloud endpoint when the row is deleted during preparation', async () => {
  await expect(
    TranscriptionService.transcribe({ ...request, sourceGone: () => rowGone }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
});

// Expo queues its upload after the call returns, so a legacy Retry (it carries the take's job id)
// goes through the native uploader, which asks the take owner at dispatch.
it('sends a legacy Retry through the native uploader, never the queued foreground upload', async () => {
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(true);
  jest
    .mocked(BackgroundUploader.upload)
    .mockResolvedValue({ status: 200, body: JSON.stringify({ text: 'Hello world.' }) } as never);
  await TranscriptionService.transcribe({
    ...request,
    requestContext: 'keyboard',
    jobId: 'legacy-1-retry-1',
  });
  expect(BackgroundUploader.upload).toHaveBeenCalledWith(
    expect.objectContaining({
      parameters: expect.objectContaining({ jobId: 'legacy-1-retry-1' }),
    }),
  );
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('keeps a first-pass keyboard dictation with a job id on the in-process upload', async () => {
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(true);
  await TranscriptionService.transcribe({
    ...request,
    requestContext: 'keyboard',
    jobId: 'legacy-1',
  });
  expect(FileSystem.uploadAsync).toHaveBeenCalledTimes(1);
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
});

it('still uploads when the row is kept', async () => {
  const result = await TranscriptionService.transcribe({ ...request, sourceGone: () => false });
  expect(result.text).toBe('Hello world.');
  expect(FileSystem.uploadAsync).toHaveBeenCalledTimes(1);
});

it('sends nothing through an own key when the row is deleted before the provider call', async () => {
  transcribeWithProvider.mockImplementationOnce(
    async ({ verifyIdentity }: { verifyIdentity: () => void }) => {
      rowGone = true;
      verifyIdentity();
      return { text: 'Hello world.', duration: 1 };
    },
  );
  await expect(
    TranscriptionService.transcribe({
      ...request,
      provider: 'byok',
      sourceGone: () => rowGone,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

// An imported word is marked for sync, which an Offline take (it sends nothing) must not start.
// The take's own pinned profile decides, so Hybrid (local speech, remote cleanup) still learns.
const offlineProfile = {
  profileId: 'offline',
  dictation: { mode: 'local' },
  cleanup: { mode: 'local' },
  cleanupOptions: {},
};
const hybridProfile = { ...offlineProfile, profileId: 'hybrid', cleanup: { mode: 'cloud' } };

it("takes the keyboard's pending corrections for an online take but not an Offline one", async () => {
  await TranscriptionService.transcribe({ ...request });
  expect(importDictionaryCandidates).toHaveBeenCalledTimes(1);

  jest.mocked(importDictionaryCandidates).mockClear();
  await TranscriptionService.transcribe({
    ...request,
    provider: 'local',
    localModel: 'missing-model',
    profile: offlineProfile,
  } as never).catch(() => undefined);
  expect(importDictionaryCandidates).not.toHaveBeenCalled();

  // No pinned profile: the take's own cleanup route decides, local speech and local cleanup is private.
  await TranscriptionService.transcribe({
    ...request,
    provider: 'local',
    localModel: 'missing-model',
    cleanupRoute: { mode: 'local', scope: 'cleanup' },
  } as never).catch(() => undefined);
  expect(importDictionaryCandidates).not.toHaveBeenCalled();
  await TranscriptionService.transcribe({
    ...request,
    provider: 'local',
    localModel: 'missing-model',
    cleanupEnabled: false,
  } as never).catch(() => undefined);
  expect(importDictionaryCandidates).not.toHaveBeenCalled();
});

it('still takes the keyboard corrections for an unprofiled take with local speech and remote cleanup', async () => {
  await TranscriptionService.transcribe({
    ...request,
    provider: 'local',
    localModel: 'missing-model',
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  } as never).catch(() => undefined);
  expect(importDictionaryCandidates).toHaveBeenCalledTimes(1);
});

it('still takes the keyboard corrections for Hybrid, whose cleanup is remote', async () => {
  await TranscriptionService.transcribe({
    ...request,
    provider: 'local',
    localModel: 'missing-model',
    profile: hybridProfile,
  } as never).catch(() => undefined);
  expect(importDictionaryCandidates).toHaveBeenCalledTimes(1);
});
