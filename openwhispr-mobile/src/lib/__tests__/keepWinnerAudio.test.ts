const mockTake: {
  context: string | null;
  audio: string | null;
  winner: { silent: boolean; version: string } | null;
} = { context: null, audio: null, winner: { silent: false, version: 'v1' } };
const mockKeep = jest.fn(async (_input: { id: string; mayKeep?: () => boolean }) => undefined);
let mockSetting = true;
let mockAlreadyKept = false;
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    takeAuthority: {
      readContext: () => mockTake.context,
      readAudio: async () => mockTake.audio,
      readWinner: () => mockTake.winner,
    },
  },
}));
jest.mock('../keptTakeAudio', () => ({
  keepTakeAudio: (input: { id: string; mayKeep?: () => boolean }) => mockKeep(input),
  keepsSuccessfulAudio: () => mockSetting,
  keptTakeAudioFor: () => (mockAlreadyKept ? { id: 'x' } : undefined),
}));
const mockReleaseVerified = jest.fn(async () => true);
jest.mock('../releaseVerifiedTakeAudio', () => ({
  releaseVerifiedTakeAudio: () => mockReleaseVerified(),
}));
jest.mock('../../services/storage/StorageService', () => ({ StorageService: {} }));
jest.mock('expo-crypto', () => ({}));
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));

import { keepWinnerAudio } from '../keepWinnerAudio';
import { releaseWinnerAudio } from '../releaseWinnerAudio';

function context(source: 'keyboard' | 'app' | 'upload', extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    source,
    route: { provider: 'cloud' },
    tone: 'default',
    translationTarget: null,
    language: null,
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: null,
    ...extra,
  });
}

beforeEach(() => {
  mockKeep.mockClear();
  mockReleaseVerified.mockClear();
  mockSetting = true;
  mockAlreadyKept = false;
  mockTake.audio = 'file:///take.m4a';
  mockTake.winner = { silent: false, version: 'v1' };
  mockTake.context = context('keyboard');
});

test('a direct keyboard winner, whose context carries no flag, is kept while the setting is on', async () => {
  await keepWinnerAudio('take-1');
  expect(mockKeep).toHaveBeenCalledTimes(1);
  expect(mockKeep.mock.calls[0][0]).toMatchObject({ id: 'take-1', sourceUri: 'file:///take.m4a' });
});

test('a keyboard winner is not kept when the setting is off', async () => {
  mockSetting = false;
  await keepWinnerAudio('take-1');
  expect(mockKeep).not.toHaveBeenCalled();
});

test('an app take keeps only when its context asked, whatever the setting says now', async () => {
  mockTake.context = context('app', { keepAudio: true });
  mockSetting = false;
  await keepWinnerAudio('take-2');
  expect(mockKeep).toHaveBeenCalledTimes(1);
  mockKeep.mockClear();
  mockTake.context = context('app');
  mockSetting = true;
  await keepWinnerAudio('take-2');
  expect(mockKeep).not.toHaveBeenCalled();
});

test('a take whose context cannot be read is never kept, since nothing proves it was a dictation', async () => {
  mockTake.context = null;
  await keepWinnerAudio('take-unknown');
  expect(mockKeep).not.toHaveBeenCalled();
});

test('an upload winner is never kept', async () => {
  mockTake.context = context('upload');
  await keepWinnerAudio('take-3');
  expect(mockKeep).not.toHaveBeenCalled();
});

test('the copy stands only while the same winner is still the take’s', async () => {
  await keepWinnerAudio('take-4', { version: 'v1' });
  const mayKeep = mockKeep.mock.calls[0][0].mayKeep!;
  expect(mayKeep()).toBe(true);
  mockTake.winner = { silent: false, version: 'v2' };
  expect(mayKeep()).toBe(false);
});

test('every release path keeps first, a silent winner keeps nothing, and a kept take is not copied twice', async () => {
  const authority = {} as never;
  await releaseWinnerAudio(authority, 'take-5', 'v1');
  expect(mockKeep).toHaveBeenCalledTimes(1);
  expect(mockReleaseVerified).toHaveBeenCalledTimes(1);
  mockKeep.mockClear();
  mockTake.winner = { silent: true, version: 'v1' };
  await releaseWinnerAudio(authority, 'take-6', 'v1');
  expect(mockKeep).not.toHaveBeenCalled();
  mockTake.winner = { silent: false, version: 'v1' };
  mockAlreadyKept = true;
  await releaseWinnerAudio(authority, 'take-7', 'v1');
  expect(mockKeep).not.toHaveBeenCalled();
});
