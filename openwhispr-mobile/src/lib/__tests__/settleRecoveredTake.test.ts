jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../../modules/app-group-storage/src', () => ({ AppGroupStorage: {} }));
jest.mock('../inferenceRouting', () => ({ snapshotTranscriptionJob: jest.fn() }));
import { Buffer } from 'buffer';
import { encodeNativeAppContext, encodeNativeUploadContext } from '../nativeKeyboardContext';
import { settleRecoveredTake } from '../settleRecoveredTake';
import type { Transcript } from '@/types';
import type { TakeRecoveryAttempt } from '../../../modules/app-group-storage/src';

const row: Transcript = {
  id: '1731000000000-take',
  text: '',
  status: 'failed',
  provider: 'cloud',
  takeTracked: true,
  requestContext: 'recording',
  audioUrl: 'file:///cache/take.m4a',
  createdAt: 1731000000000,
  updatedAt: 1731000000000,
};
const context = encodeNativeAppContext({
  route: { provider: 'cloud', cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } },
  language: 'en',
  localModel: null,
  cleanupEnabled: true,
  usageIdentity: { userId: 'user-42', isAnonymous: false },
});
function setup() {
  const authority = {
    readContext: jest.fn(() => context),
    listRecoveryAttempts: jest.fn((): TakeRecoveryAttempt[] => [
      {
        ordinal: 0,
        provider: 'cloud' as const,
        expectedUnits: ['whole'],
        transfers: [
          {
            unit: 'whole',
            transferId: 'transfer-42',
            completed: true,
            purpose: 'cloudFused' as const,
          },
        ],
      },
    ]),
    readCompletion: jest.fn(() =>
      JSON.stringify({
        status: 200,
        body: Buffer.from(
          JSON.stringify({
            text: 'We met Monday.',
            originalText: 'we met monday',
            cleanupApplied: true,
            processingMs: 120,
            cleanupMs: 30,
          }),
        ).toString('base64'),
      }),
    ),
    classifyCloud: jest.fn(() => 'needsProcessing'),
    classifyProvider: jest.fn(() => 'pending'),
    recordRecoveredSuccess: jest.fn(() => 0 as number | null),
    readWinner: jest.fn(() => ({
      ordinal: 0,
      version: 'winner-42',
      silent: false,
      historyAcknowledged: false,
    })),
  };
  const currentIdentity = jest.fn(() => ({
    initialized: true,
    identity: { userId: 'user-42', isAnonymous: false },
    localOnlyMode: false,
  }));
  const finish = jest.fn(async (_request: unknown, recovered: any, _lifecycle?: any) => ({
    text: recovered.transcription.text,
    originalText: recovered.transcription.originalText!,
    transcription: { ...recovered.transcription, run: { transcribeMs: 120, cleanupMs: 30 } },
    cleanupApplied: true,
    fusedCleanup: true,
  }));
  return {
    row,
    ordinal: 0,
    authority,
    currentIdentity,
    finish,
    saveWinner: jest.fn(async () => true),
  };
}

it('settles the exact recovered upload and saves the native winner without copying', async () => {
  const input = setup();
  await expect(settleRecoveredTake(input)).resolves.toBe('saved');
  expect(input.authority.readCompletion).toHaveBeenCalledWith(row.id, 0, 'transfer-42');
  expect(input.finish).toHaveBeenCalledWith(
    expect.objectContaining({ requestContext: 'recording', cleanupEnabled: true }),
    expect.objectContaining({ fusedCleanup: true }),
    expect.anything(),
  );
  const [id, ordinal, ids, payload] = input.authority.recordRecoveredSuccess.mock
    .calls[0] as unknown as [string, number, string[], string];
  expect([id, ordinal, ids]).toEqual([row.id, 0, ['transfer-42']]);
  expect(JSON.parse(payload)).toMatchObject({
    text: 'We met Monday.',
    originalText: 'we met monday',
    status: 'completed',
    run: { transcribeMs: 120, cleanupMs: 30 },
  });
  expect(input.saveWinner).toHaveBeenCalledWith(row.id);
});

it('recovers a selected file under its captured upload scope', async () => {
  const input = setup();
  input.authority.readContext.mockReturnValue(
    encodeNativeUploadContext({
      route: { provider: 'cloud' },
      language: 'es',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  await expect(
    settleRecoveredTake({ ...input, row: { ...row, requestContext: 'file' } }),
  ).resolves.toBe('saved');
  expect(input.finish).toHaveBeenCalledWith(
    expect.objectContaining({ requestContext: 'file', purpose: 'upload', language: 'es' }),
    expect.anything(),
    expect.anything(),
  );
});

it('leaves another account, local-only mode and changed identity pending', async () => {
  const input = setup();
  input.currentIdentity.mockReturnValueOnce({
    initialized: true,
    identity: { userId: 'user-43', isAnonymous: false },
    localOnlyMode: false,
  });
  await expect(settleRecoveredTake(input)).resolves.toBe('waiting');
  expect(input.finish).not.toHaveBeenCalled();
  expect(input.authority.listRecoveryAttempts).not.toHaveBeenCalled();
  input.currentIdentity.mockReturnValueOnce({
    initialized: true,
    identity: { userId: 'user-42', isAnonymous: false },
    localOnlyMode: true,
  });
  await expect(settleRecoveredTake(input)).resolves.toBe('waiting');
  input.finish.mockImplementationOnce(async (_request, recovered) => {
    input.currentIdentity.mockReturnValue({
      initialized: true,
      identity: { userId: 'user-43', isAnonymous: false },
      localOnlyMode: false,
    });
    return {
      text: recovered.transcription.text,
      originalText: recovered.transcription.originalText!,
      transcription: recovered.transcription,
      cleanupApplied: true,
      fusedCleanup: true,
    };
  });
  await expect(settleRecoveredTake(input)).resolves.toBe('waiting');
  expect(input.authority.recordRecoveredSuccess).not.toHaveBeenCalled();
});

it('recovers an expressly approved Cloud fallback in On-Device mode without widening its account', async () => {
  const input = setup();
  const original = encodeNativeAppContext({
    route: { provider: 'local' },
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  const fallback = encodeNativeAppContext({
    route: { provider: 'cloud' },
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
    cloudFallbackConsent: true,
  });
  input.authority.readContext.mockReturnValue(original);
  const attempts = input.authority.listRecoveryAttempts();
  input.authority.listRecoveryAttempts.mockReturnValue([
    { ...attempts[0], ordinal: 1, context: fallback },
  ]);
  input.currentIdentity.mockReturnValue({
    initialized: true,
    identity: { userId: 'user-42', isAnonymous: false },
    localOnlyMode: true,
  });
  await expect(settleRecoveredTake({ ...input, ordinal: 1 })).resolves.toBe('saved');
  expect(input.authority.recordRecoveredSuccess).toHaveBeenCalledWith(
    row.id,
    1,
    ['transfer-42'],
    expect.any(String),
  );
  const wrong = encodeNativeAppContext({
    route: { provider: 'cloud' },
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'other', isAnonymous: false },
    cloudFallbackConsent: true,
  });
  input.authority.listRecoveryAttempts.mockReturnValue([
    { ...attempts[0], ordinal: 1, context: wrong },
  ]);
  input.authority.recordRecoveredSuccess.mockClear();
  await expect(settleRecoveredTake({ ...input, ordinal: 1 })).resolves.toBe('waiting');
  expect(input.authority.recordRecoveredSuccess).not.toHaveBeenCalled();

  // The consent is for the Cloud route alone, so a fallback that carries a profile is refused.
  const withProfile = JSON.stringify({
    ...JSON.parse(fallback),
    profile: { profileId: 'hybrid', cleanupOptions: {} },
  });
  input.authority.listRecoveryAttempts.mockReturnValue([
    { ...attempts[0], ordinal: 1, context: withProfile },
  ]);
  await expect(settleRecoveredTake({ ...input, ordinal: 1 })).resolves.toBe('waiting');
  expect(input.authority.recordRecoveredSuccess).not.toHaveBeenCalled();
  input.authority.listRecoveryAttempts.mockReturnValue([
    { ...attempts[0], ordinal: 1, context: wrong },
  ]);

  input.currentIdentity
    .mockReturnValueOnce({
      initialized: true,
      identity: { userId: 'user-42', isAnonymous: false },
      localOnlyMode: true,
    })
    .mockReturnValue({
      initialized: true,
      identity: { userId: 'other', isAnonymous: false },
      localOnlyMode: true,
    });
  await expect(settleRecoveredTake({ ...input, ordinal: 1 })).resolves.toBe('waiting');
  expect(input.finish).toHaveBeenCalledTimes(1);
  expect(input.authority.recordRecoveredSuccess).not.toHaveBeenCalled();
});

it('does not save a provisional retry or an unclassified completion', async () => {
  const input = setup();
  input.authority.classifyCloud.mockReturnValueOnce('pending');
  await expect(settleRecoveredTake(input)).resolves.toBe('waiting');
  expect(input.finish).not.toHaveBeenCalled();
  input.authority.readWinner.mockReturnValueOnce(null as never);
  await expect(settleRecoveredTake(input)).resolves.toBe('waiting');
  expect(input.saveWinner).not.toHaveBeenCalled();
});

it('runs no cleanup for a take whose recording was removed, before or during the pass', async () => {
  const before = setup();
  await expect(settleRecoveredTake({ ...before, mayFinish: () => false })).resolves.toBe('waiting');
  expect(before.finish).not.toHaveBeenCalled();

  const during = setup();
  let present = true;
  during.finish.mockImplementation(async (_request: unknown, recovered: any, lifecycle?: any) => {
    present = false;
    expect(lifecycle.shouldCancel?.()).toBe(true);
    return {
      text: recovered.transcription.text,
      originalText: recovered.transcription.originalText!,
      transcription: { ...recovered.transcription, run: {} },
      cleanupApplied: false,
      fusedCleanup: false,
    };
  });
  await expect(settleRecoveredTake({ ...during, mayFinish: () => present })).resolves.toBe(
    'waiting',
  );
  expect(during.authority.recordRecoveredSuccess).not.toHaveBeenCalled();
  expect(during.saveWinner).not.toHaveBeenCalled();
});
