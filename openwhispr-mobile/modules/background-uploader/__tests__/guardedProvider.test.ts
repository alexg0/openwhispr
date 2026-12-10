import { BackgroundUploader } from '../src';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => {
  const native = {
    requestProvider: jest.fn().mockResolvedValue({ status: 200, body: '{"text":"Hello"}' }),
    supportsGuardedProvider: jest.fn(() => true),
  };
  return { requireNativeModule: () => native, __native: native };
});

const { __native: native } = jest.requireMock('expo');
const requestProvider = native.requestProvider as jest.Mock;
const supportsGuardedProvider = native.supportsGuardedProvider as jest.Mock;
const routeSnapshot = JSON.stringify({
  version: 1,
  jobId: 'take-42',
  requestContext: 'keyboard',
  route: {
    provider: 'byok',
    inferenceRoute: {
      mode: 'providers',
      scope: 'dictation',
      providerId: 'openai',
      modelId: 'whisper-1',
      endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    },
  },
});
const request = {
  requestId: 'provider-request-42',
  routeSnapshot,
  recoveryAudioUri: 'file:///recording.m4a',
  url: 'https://api.openai.com/v1/audio/transcriptions',
  method: 'POST' as const,
  fileUri: 'file:///recording.m4a',
};
const guardedTake = { takeId: 'take-42', attempt: 1, transferId: 'transfer-42', unit: 'whole' };

beforeEach(() => {
  requestProvider.mockClear();
  supportsGuardedProvider.mockReset().mockReturnValue(true);
});

it('does not treat a missing native recovery inventory or eraser as empty or erased', () => {
  expect(() => BackgroundUploader.listProviderRecoveryJobIds()).toThrow('inventory is unavailable');
  expect(() => BackgroundUploader.clearProviderRecovery('take-42')).toThrow(
    'erasure is unavailable',
  );
});

it.each([null, {}, [''], [42], ['x'.repeat(129)]])(
  'refuses a malformed native recovery inventory',
  (inventory) => {
    native.listProviderRecoveryJobIds = jest.fn(() => inventory);
    try {
      expect(() => BackgroundUploader.listProviderRecoveryJobIds()).toThrow(
        'inventory is unreadable',
      );
    } finally {
      delete native.listProviderRecoveryJobIds;
    }
  },
);

it('returns a readable native recovery inventory unchanged', () => {
  native.listProviderRecoveryJobIds = jest.fn(() => ['take-42', 'take-43']);
  try {
    expect(BackgroundUploader.listProviderRecoveryJobIds()).toEqual(['take-42', 'take-43']);
  } finally {
    delete native.listProviderRecoveryJobIds;
  }
});

it('passes the exact take and transfer identity with the original provider recovery request', async () => {
  await BackgroundUploader.requestProvider({ ...request, guardedTake });
  expect(requestProvider).toHaveBeenCalledWith({
    ...request,
    guardedTakeId: 'take-42',
    guardedAttempt: 1,
    guardedTransferId: 'transfer-42',
    guardedUnit: 'whole',
  });
});

it.each([false, undefined])(
  'refuses guarded requests when native support is %s',
  async (support) => {
    supportsGuardedProvider.mockReturnValue(support);
    await expect(
      BackgroundUploader.requestProvider({ ...request, guardedTake }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ADMISSION_DENIED',
    });
    expect(requestProvider).not.toHaveBeenCalled();
  },
);

it.each([
  { ...guardedTake, takeId: '' },
  { ...guardedTake, attempt: -1 },
  { ...guardedTake, attempt: 1.5 },
  { ...guardedTake, attempt: Number.MAX_SAFE_INTEGER + 1 },
  { ...guardedTake, transferId: '' },
  { ...guardedTake, unit: '' },
])('refuses an incomplete guarded provider identity before calling native', async (identity) => {
  await expect(
    BackgroundUploader.requestProvider({ ...request, guardedTake: identity }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ADMISSION_DENIED' });
  expect(requestProvider).not.toHaveBeenCalled();
});

it('refuses a null guarded identity instead of sending unguarded', async () => {
  await expect(
    BackgroundUploader.requestProvider({
      ...request,
      guardedTake: null as unknown as typeof guardedTake,
    }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ADMISSION_DENIED' });
  expect(requestProvider).not.toHaveBeenCalled();
});

it('keeps unguarded provider requests usable on older native builds', async () => {
  supportsGuardedProvider.mockReturnValue(false);
  await BackgroundUploader.requestProvider(request);
  expect(requestProvider).toHaveBeenCalledWith(request);
});
