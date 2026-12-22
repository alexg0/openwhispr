jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../../modules/app-group-storage/src', () => ({ AppGroupStorage: {} }));
jest.mock('../inferenceRouting', () => ({ snapshotTranscriptionJob: jest.fn() }));

const mockReleaseWinnerAudio = jest.fn(async (..._args: unknown[]) => true);
jest.mock('../releaseWinnerAudio', () => ({
  releaseWinnerAudio: (...args: unknown[]) => mockReleaseWinnerAudio(...args),
}));

import {
  decodeNativeKeyboardContext,
  encodeNativeKeyboardContext,
  decodeNativeTakeContext,
  encodeNativeAppContext,
  encodeNativeUploadContext,
} from '../nativeKeyboardContext';
import { retryNativeKeyboardTake } from '../retryNativeKeyboardTake';
import { DEFAULT_DICTATION_PROFILES, resolveDictationProfile } from '../dictationProfiles';
import type { Transcript } from '@/types';
import type { TakeVerdict, TakeWinner } from '../../../modules/app-group-storage/src';

const context = encodeNativeKeyboardContext({
  route: { provider: 'cloud', cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } },
  tone: 'raw',
  translationTarget: null,
  language: 'en',
  localModel: null,
  cleanupEnabled: false,
  usageIdentity: { userId: 'user-42', isAnonymous: false },
});
const row: Transcript = {
  id: 'take-42',
  text: '',
  takeTracked: true,
  status: 'failed',
  provider: 'cloud',
  audioUrl: 'file:///cache/take-42.m4a',
  audioFileName: 'recording.m4a',
  audioMimeType: 'audio/m4a',
  createdAt: 1731000000000,
  updatedAt: 1731000000000,
  requestContext: 'keyboard',
};
const result = {
  text: 'We met Monday.',
  originalText: 'we met monday',
  cleanupApplied: false,
  fusedCleanup: false,
  transcription: {
    text: 'we met monday',
    provider: 'cloud' as const,
    duration: 1,
    guardedTransferIds: ['transfer-42'],
  },
};
function setup() {
  const authority = {
    readContext: jest.fn(() => context),
    readAudio: jest.fn(() => row.audioUrl!),
    registerRetry: jest.fn(() => 1),
    registerRetryWithContext: jest.fn((_id: string, _context: string) => 1),
    bindProvider: jest.fn(),
    classifyCloud: jest.fn(() => 'pending'),
    classifyProvider: jest.fn(() => 'pending'),
    recordVerdict: jest.fn(
      (_id: string, _ordinal: number, _verdict: TakeVerdict) => null as number | null,
    ),
    recordRecoveredSuccess: jest.fn(
      (_id: string, _ordinal: number, _ids: string[], _payload: string) => null as number | null,
    ),
    readWinner: jest.fn(() => null as TakeWinner | null),
    beginVerifiedAudioErasure: jest.fn(async () => ({})),
    finishVerifiedAudioErasure: jest.fn(async () => true),
  };
  const process = jest.fn(async () => result);
  const saveWinner = jest.fn(async () => true);
  return {
    row,
    authority,
    decodeContext: decodeNativeKeyboardContext,
    identity: { userId: 'user-42', isAnonymous: false },
    initialized: true,
    localOnlyMode: false,
    process,
    saveWinner,
  };
}

it('reuses the captured usage id for a migrated Cloud Retry', async () => {
  const input = setup();
  input.authority.readContext.mockReturnValue(
    JSON.stringify({ ...JSON.parse(context), usageId: 'usage-42' }),
  );
  await retryNativeKeyboardTake(input);
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      jobId: 'take-42',
      clientTranscriptionId: 'usage-42',
    }),
  );
});

it('retries an app recording with its captured route and recording context', async () => {
  const input = setup();
  input.authority.readContext.mockReturnValue(
    encodeNativeAppContext({
      route: { provider: 'cloud', cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } },
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  await expect(
    retryNativeKeyboardTake({
      ...input,
      decodeContext: decodeNativeTakeContext,
      row: { ...row, requestContext: 'recording' },
    }),
  ).resolves.toBe('waiting');
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      requestContext: 'recording',
      keyboardTone: undefined,
      translationTarget: undefined,
      cleanupEnabled: false,
      guardedTake: {
        takeId: 'take-42',
        attempt: 1,
        usageIdentity: { userId: 'user-42', isAnonymous: false },
      },
    }),
  );
});

it('retries a file upload under its captured upload scope', async () => {
  const input = setup();
  input.authority.readContext.mockReturnValue(
    encodeNativeUploadContext({
      route: { provider: 'cloud' },
      language: 'es',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: input.identity,
    }),
  );
  await retryNativeKeyboardTake({
    ...input,
    decodeContext: decodeNativeTakeContext,
    row: { ...row, requestContext: 'file' },
  });
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({ requestContext: 'file', purpose: 'upload', language: 'es' }),
  );
});

it('persists the expressly approved app Cloud fallback before upload, without delivering Retry', async () => {
  const input = setup();
  const original = encodeNativeAppContext({
    route: { provider: 'local' },
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: input.identity,
  });
  input.authority.readContext.mockReturnValue(original);
  const fallback = decodeNativeTakeContext(
    encodeNativeAppContext({
      route: { provider: 'cloud' },
      language: 'en',
      localModel: null,
      cleanupEnabled: true,
      usageIdentity: input.identity,
      cloudFallbackConsent: true,
    }),
  );
  await expect(
    retryNativeKeyboardTake({
      ...input,
      decodeContext: decodeNativeTakeContext,
      row: { ...row, requestContext: 'recording' },
      localOnlyMode: true,
      cloudFallback: fallback,
    }),
  ).resolves.toBe('waiting');
  expect(input.authority.registerRetryWithContext).toHaveBeenCalledWith(
    row.id,
    JSON.stringify(fallback),
  );
  expect(input.authority.registerRetryWithContext.mock.invocationCallOrder[0]).toBeLessThan(
    input.process.mock.invocationCallOrder[0],
  );
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'cloud',
      requestContext: 'recording',
      guardedTake: expect.objectContaining({ attempt: 1 }),
    }),
  );
  expect(input.saveWinner).not.toHaveBeenCalled();
  await expect(
    retryNativeKeyboardTake({
      ...input,
      decodeContext: decodeNativeTakeContext,
      cloudFallback: { ...fallback, usageIdentity: { userId: 'other', isAnonymous: false } },
    }),
  ).rejects.toThrow('fallback settings');
  await expect(
    retryNativeKeyboardTake({
      ...input,
      decodeContext: decodeNativeTakeContext,
      cloudFallback: { ...fallback, usageId: 'another-usage-id' },
    }),
  ).rejects.toThrow('fallback settings');
  // The consent is for the Cloud route alone, never for a pinned profile's own stages.
  await expect(
    retryNativeKeyboardTake({
      ...input,
      decodeContext: decodeNativeTakeContext,
      cloudFallback: {
        ...fallback,
        profile: resolveDictationProfile(
          DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'offline')!,
        ),
      },
    }),
  ).rejects.toThrow('fallback settings');
});

it('keeps a later success provisional and does not save, copy or release it while the original is unresolved', async () => {
  const input = setup();
  await expect(retryNativeKeyboardTake(input)).resolves.toBe('waiting');
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      audioUri: row.audioUrl,
      provider: 'cloud',
      language: 'en',
      cleanupEnabled: false,
      keyboardTone: 'raw',
      guardedTake: {
        takeId: 'take-42',
        attempt: 1,
        usageIdentity: { userId: 'user-42', isAnonymous: false },
      },
      jobId: 'take-42',
    }),
  );
  expect(input.authority.recordRecoveredSuccess).toHaveBeenCalledWith(
    'take-42',
    1,
    ['transfer-42'],
    expect.any(String),
  );
  const payload = JSON.parse(input.authority.recordRecoveredSuccess.mock.calls[0][3]);
  expect(payload).toMatchObject({
    id: 'take-42',
    text: 'We met Monday.',
    originalText: 'we met monday',
    status: 'completed',
  });
  expect(input.saveWinner).not.toHaveBeenCalled();
  expect(mockReleaseWinnerAudio).not.toHaveBeenCalled();
});

it('saves the native winner rather than assuming the Retry won', async () => {
  const input = setup();
  input.authority.readWinner.mockReturnValue({
    ordinal: 0,
    version: 'original-winner',
    silent: false,
    historyAcknowledged: false,
    payload: 'original',
  });
  await expect(retryNativeKeyboardTake(input)).resolves.toBe('saved');
  expect(input.saveWinner).toHaveBeenCalledWith('take-42');
  expect(mockReleaseWinnerAudio).not.toHaveBeenCalled();
});

it('does not report a winner saved when History refuses it', async () => {
  const input = setup();
  input.authority.readWinner.mockReturnValue({
    ordinal: 1,
    version: 'winner-1',
    silent: false,
    historyAcknowledged: false,
  });
  input.saveWinner.mockResolvedValueOnce(false);
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('not saved in History');
  expect(mockReleaseWinnerAudio).not.toHaveBeenCalled();
});

it('refuses an account change and an On-Device-only mode before registering or uploading', async () => {
  const input = setup();
  await expect(
    retryNativeKeyboardTake({ ...input, identity: { userId: 'user-43', isAnonymous: false } }),
  ).rejects.toThrow('account');
  await expect(retryNativeKeyboardTake({ ...input, localOnlyMode: true })).rejects.toThrow(
    'On-Device',
  );
  expect(input.authority.registerRetry).not.toHaveBeenCalled();
  expect(input.process).not.toHaveBeenCalled();
});

it('does not send the recording again while the authority holds an unconfirmed earlier attempt', async () => {
  const input = setup();
  input.authority.registerRetry.mockImplementation(() => {
    throw new Error('blocked');
  });
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow(
    'without sending the recording again',
  );
  expect(input.authority.bindProvider).not.toHaveBeenCalled();
  expect(input.process).not.toHaveBeenCalled();
});

it('refuses a different retained recording and a native provider bind refusal', async () => {
  const input = setup();
  input.authority.readAudio.mockReturnValueOnce('file:///cache/another-take.m4a');
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('original recording');
  input.authority.bindProvider.mockImplementationOnce(() => {
    throw new Error('Take was cleared');
  });
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('Take was cleared');
  expect(input.process).not.toHaveBeenCalled();
});

it('does not convert an unconfirmed provider failure into silence', async () => {
  const input = setup();
  input.process.mockRejectedValueOnce(new Error('No speech detected'));
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('No speech detected');
  expect(input.authority.recordVerdict).not.toHaveBeenCalled();
});

it('records a native confirmed failure without calling it silence', async () => {
  const input = setup();
  input.process.mockRejectedValueOnce(new Error('Provider refused the request'));
  input.authority.classifyCloud.mockReturnValue('failure');
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('Provider refused the request');
  expect(input.authority.recordVerdict).toHaveBeenCalledWith('take-42', 1, { kind: 'failure' });
});

it('records an on-device failure after the local attempt throws', async () => {
  const input = setup();
  input.decodeContext = (raw) => ({
    ...decodeNativeKeyboardContext(raw),
    route: { provider: 'local' },
  });
  input.process.mockRejectedValueOnce(new Error('Local model failed'));
  await expect(retryNativeKeyboardTake(input)).rejects.toThrow('Local model failed');
  expect(input.authority.recordVerdict).toHaveBeenCalledWith('take-42', 1, { kind: 'failure' });
});

it('settles only the native whole-take silence classification and holds it behind the original', async () => {
  const input = setup();
  input.process.mockRejectedValueOnce(new Error('No speech detected'));
  input.authority.classifyCloud.mockReturnValue('silence');
  await expect(retryNativeKeyboardTake(input)).resolves.toBe('waiting');
  expect(input.authority.recordVerdict).toHaveBeenCalledWith('take-42', 1, { kind: 'silence' });
  expect(input.saveWinner).not.toHaveBeenCalled();
});

describe('retrying a saved app take under its pinned profile', () => {
  const appContext = encodeNativeAppContext({
    route: { provider: 'local' },
    language: 'en',
    localModel: 'parakeet-v3',
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  const offline = resolveDictationProfile(
    DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'offline')!,
  );
  it('retries a captured profile take with the profile it was captured with', async () => {
    const input = setup();
    input.authority.readContext.mockReturnValue(
      encodeNativeAppContext({
        route: { provider: 'local', cleanupRoute: undefined },
        language: 'en',
        localModel: 'parakeet-v3',
        cleanupEnabled: true,
        profile: offline,
        usageIdentity: { userId: 'user-42', isAnonymous: false },
      }),
    );
    await retryNativeKeyboardTake({ ...input, decodeContext: decodeNativeTakeContext });
    expect(input.process).toHaveBeenCalledWith(expect.objectContaining({ profile: offline }));
  });
});

// OPEN-72 finding 1: a row deleted while Retry prepares must never reach the take authority or a send.
it('registers no attempt and sends nothing when the recording is deleted before Retry starts', async () => {
  const input = setup();
  await expect(retryNativeKeyboardTake({ ...input, stillWanted: () => false })).rejects.toThrow(
    'This recording was deleted.',
  );
  expect(input.authority.registerRetry).not.toHaveBeenCalled();
  expect(input.authority.registerRetryWithContext).not.toHaveBeenCalled();
  expect(input.process).not.toHaveBeenCalled();
});

it('sends nothing when the recording is deleted after the attempt registered', async () => {
  const input = setup();
  const wanted = jest.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await expect(retryNativeKeyboardTake({ ...input, stillWanted: wanted })).rejects.toThrow(
    'This recording was deleted.',
  );
  expect(input.authority.registerRetry).toHaveBeenCalledTimes(1);
  expect(input.process).not.toHaveBeenCalled();
});
