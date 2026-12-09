import * as FileSystem from 'expo-file-system/legacy';
import { AudioTools } from '../../../../modules/audio-tools/src';
import { AppGroupStorage } from '../../../../modules/app-group-storage/src';
import { BackgroundUploader } from '../../../../modules/background-uploader/src';
import { TranscriptionService } from '../TranscriptionService';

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
jest.mock('../LocalTranscriptionService', () => ({ LocalTranscriptionService: {} }));
jest.mock('@/lib/dictationHints', () => ({
  buildDictationHintTiers: () => [[], [], []],
  buildLlmDictionary: () => ({ personal: [], shared: [] }),
  isDictationContext: () => true,
}));
jest.mock('@/lib/cleanupTranscript', () => ({ CLEANUP_TIMEOUT_MS: 30000 }));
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
  AppGroupStorage: { takeAuthority: { declareUnits: jest.fn() } },
  APP_GROUP_KEYS: {},
}));

const { randomUUID } = jest.requireMock('@/lib/uuid');
const guardedTake = { takeId: 'keyboard-take-42', attempt: 1 };
const request = {
  audioUri: 'file:///recording.wav',
  provider: 'cloud' as const,
  requestContext: 'keyboard' as const,
  clientTranscriptionId: 'recording-42',
  guardedTake,
};
const response = { status: 200, body: JSON.stringify({ text: 'Hello world.' }) };

beforeEach(() => {
  jest.clearAllMocks();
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

it('declares the whole take before routing a small keyboard upload through native admission', async () => {
  const result = await TranscriptionService.transcribe(request);
  expect(result.text).toBe('Hello world.');
  expect(AppGroupStorage.takeAuthority.declareUnits).toHaveBeenCalledWith('keyboard-take-42', 1, [
    'whole',
  ]);
  expect(BackgroundUploader.upload).toHaveBeenCalledWith(
    expect.objectContaining({
      guardedTake: { ...guardedTake, transferId: 'transfer-0', unit: 'whole' },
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
    expect((await result).text).toBe('Hello world.');
    expect(
      jest
        .mocked(BackgroundUploader.upload)
        .mock.calls.map(([options]) => options.guardedTake?.transferId),
    ).toEqual(['transfer-0', 'transfer-1']);
  } finally {
    jest.useRealTimers();
  }
});

it('does not use an unguarded provider route when a guarded take is requested', async () => {
  await expect(
    TranscriptionService.transcribe({ ...request, provider: 'byok' }),
  ).rejects.toMatchObject({
    code: 'BG_UPLOAD_GUARD_UNAVAILABLE',
  });
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});

it('does not fall back to an unguarded upload when native admission is unavailable', async () => {
  jest.mocked(BackgroundUploader.isAvailable).mockReturnValue(false);
  await expect(TranscriptionService.transcribe(request)).rejects.toMatchObject({
    code: 'BG_UPLOAD_GUARD_UNAVAILABLE',
  });
  expect(BackgroundUploader.upload).not.toHaveBeenCalled();
  expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
});
