import { BackgroundUploader } from '../src';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => {
  const native = {
    upload: jest.fn().mockResolvedValue({ status: 200, body: 'transcript' }),
    supportsGuardedTake: jest.fn(() => true),
  };
  return { requireNativeModule: () => native, __native: native };
});

const { __native: native } = jest.requireMock('expo');
const mockUpload = native.upload as jest.Mock;
const mockSupportsGuardedTake = native.supportsGuardedTake as jest.Mock;

const upload = { url: 'https://example.com/transcribe', fileUri: 'file:///recording.wav' };
const guardedTake = { takeId: 'take-42', attempt: 1, transferId: 'transfer-42', unit: 'whole' };

beforeEach(() => {
  mockUpload.mockClear();
  mockSupportsGuardedTake.mockReset().mockReturnValue(true);
});

it('passes the exact take and transfer identity to the native upload boundary', async () => {
  await BackgroundUploader.upload({ ...upload, guardedTake, guardedPurpose: 'cloudFused' });
  expect(mockUpload).toHaveBeenCalledWith(
    expect.objectContaining({
      guardedPurpose: 'cloudFused',
      guardedTakeId: 'take-42',
      guardedAttempt: 1,
      guardedTransferId: 'transfer-42',
      guardedUnit: 'whole',
    }),
  );
});

it('refuses a guarded upload when the native build cannot enforce it', async () => {
  mockSupportsGuardedTake.mockReturnValue(false);
  await expect(BackgroundUploader.upload({ ...upload, guardedTake })).rejects.toMatchObject({
    code: 'BG_UPLOAD_GUARD_UNAVAILABLE',
  });
  expect(mockUpload).not.toHaveBeenCalled();
});

it('refuses an incomplete identity before calling native upload', async () => {
  await expect(
    BackgroundUploader.upload({ ...upload, guardedTake: { ...guardedTake, transferId: '' } }),
  ).rejects.toMatchObject({ code: 'BG_UPLOAD_GUARD_UNAVAILABLE' });
  expect(mockUpload).not.toHaveBeenCalled();
});

it('keeps unguarded uploads usable on older native builds', async () => {
  mockSupportsGuardedTake.mockReturnValue(false);
  await BackgroundUploader.upload(upload);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});
