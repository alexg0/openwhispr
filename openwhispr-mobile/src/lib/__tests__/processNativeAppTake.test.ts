const mockReleaseWinnerAudio = jest.fn(async (..._args: unknown[]) => true);
jest.mock('../releaseWinnerAudio', () => ({
  releaseWinnerAudio: (...args: unknown[]) => mockReleaseWinnerAudio(...args),
}));

import { processNativeAppTake } from '../processNativeAppTake';
import type { TakeVerdict, TakeWinner } from '../../../modules/app-group-storage/src';
import type { NativeTakeContext } from '../nativeKeyboardContext';
import { DEFAULT_DICTATION_PROFILES, resolveDictationProfile } from '../dictationProfiles';

const context: NativeTakeContext = {
  version: 1,
  source: 'app',
  route: { provider: 'cloud', cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' } },
  tone: 'default',
  translationTarget: null,
  language: 'en',
  localModel: null,
  cleanupEnabled: true,
  usageIdentity: { userId: 'user-42', isAnonymous: false },
};
function setup() {
  let winner: TakeWinner | null = null;
  const authority = {
    retainAudio: jest.fn(async () => 'file:///cache/retained.m4a'),
    registerContinuation: jest.fn(() => 1),
    bindProvider: jest.fn(),
    classifyCloud: jest.fn(() => 'pending'),
    classifyProvider: jest.fn(() => 'pending'),
    recordVerdict: jest.fn((_id: string, ordinal: number, verdict: TakeVerdict): number | null => {
      if (verdict.kind === 'success')
        winner = {
          ordinal,
          version: 'winner-42',
          silent: false,
          historyAcknowledged: false,
          payload: verdict.payload,
        };
      if (verdict.kind === 'silence')
        winner = { ordinal, version: 'silent-42', silent: true, historyAcknowledged: false };
      return winner?.ordinal ?? null;
    }),
    recordRecoveredSuccess: jest.fn(
      (_id: string, ordinal: number, _ids: string[], payload: string): number | null => {
        winner = {
          ordinal,
          version: 'winner-42',
          silent: false,
          historyAcknowledged: false,
          payload,
        };
        return ordinal;
      },
    ),
    readWinner: jest.fn(() => winner),
    beginVerifiedAudioErasure: jest.fn(async () => ({})),
    finishVerifiedAudioErasure: jest.fn(async () => true),
    copyAppInitial: jest.fn(async () => true),
    claimAppDelivery: jest.fn(() => 'We met Monday.'),
  };
  const saveWinner = jest.fn(async () => {
    if (winner) winner = { ...winner, historyAcknowledged: true };
    return true;
  });
  const process = jest.fn(async () => ({
    text: 'We met Monday.',
    originalText: 'we met monday',
    cleanupApplied: true,
    fusedCleanup: false,
    transcription: {
      text: 'We met Monday.',
      provider: 'cloud' as const,
      duration: 2,
      guardedTransferIds: ['transfer-42'],
      run: { transcribeMs: 120 },
    },
  }));
  return {
    id: '1731000000000-take',
    context,
    fileUri: 'file:///tmp/recording.m4a',
    fileName: 'recording.m4a',
    mimeType: 'audio/m4a',
    authority,
    analyze: jest.fn(async () => ({ noSpeechLikely: true })),
    process,
    saveWinner,
    onFailed: jest.fn(async () => {}),
    isCurrent: () => true,
    mayWrite: () => true,
    delivery: 'insert' as const,
    insert: jest.fn(),
  };
}
it('retains audio before VAD and sends a quiet Cloud take through its captured guarded route', async () => {
  const input = setup();
  await expect(processNativeAppTake(input)).resolves.toBe('delivered');
  expect(input.authority.retainAudio.mock.invocationCallOrder[0]).toBeLessThan(
    input.analyze.mock.invocationCallOrder[0],
  );
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      audioUri: 'file:///cache/retained.m4a',
      requestContext: 'recording',
      cleanupEnabled: true,
      guardedTake: { takeId: input.id, attempt: 0, usageIdentity: context.usageIdentity },
    }),
  );
  expect(input.insert).toHaveBeenCalledWith('We met Monday.');
  expect(input.authority.recordRecoveredSuccess).toHaveBeenCalledWith(
    input.id,
    0,
    ['transfer-42'],
    expect.stringContaining('we met monday'),
  );
});
it('processes a selected file with its captured upload scope and no automatic insertion', async () => {
  const input = setup();
  const upload = { ...context, source: 'upload' as const, language: 'es' };
  await expect(
    processNativeAppTake({
      ...input,
      context: upload,
      isCurrent: () => false,
      analyze: jest.fn(async () => null),
    }),
  ).resolves.toBe('saved');
  expect(input.authority.retainAudio).toHaveBeenCalledWith(input.id, input.fileUri, 'm4a', true);
  expect(input.process).toHaveBeenCalledWith(
    expect.objectContaining({
      requestContext: 'file',
      purpose: 'upload',
      language: 'es',
      clientTranscriptionId: `file-${input.id}`,
    }),
  );
  const payload = input.authority.recordRecoveredSuccess.mock.calls[0][3];
  expect(JSON.parse(payload)).toMatchObject({
    requestContext: 'file',
    originalText: 'we met monday',
  });
  expect(input.insert).not.toHaveBeenCalled();
});

it('settles local VAD silence without an upload', async () => {
  const input = setup();
  await expect(
    processNativeAppTake({ ...input, context: { ...context, route: { provider: 'local' } } }),
  ).resolves.toBe('silent');
  expect(input.process).not.toHaveBeenCalled();
  expect(input.authority.recordVerdict).toHaveBeenCalledWith(input.id, 0, { kind: 'silence' });
  expect(mockReleaseWinnerAudio).toHaveBeenCalledWith(input.authority, input.id, 'silent-42');
});
it('still reports local silence when releasing its audio rejects', async () => {
  const input = setup();
  mockReleaseWinnerAudio.mockRejectedValueOnce(new Error('TAKE_AUDIO_UNAVAILABLE'));
  await expect(
    processNativeAppTake({ ...input, context: { ...context, route: { provider: 'local' } } }),
  ).resolves.toBe('silent');
});
it('still reports silence after a failed provider when releasing its audio rejects', async () => {
  const input = setup();
  input.authority.classifyCloud.mockReturnValueOnce('silence');
  input.process.mockRejectedValueOnce(new Error('empty'));
  mockReleaseWinnerAudio.mockRejectedValueOnce(new Error('TAKE_AUDIO_UNAVAILABLE'));
  await expect(processNativeAppTake(input)).resolves.toBe('silent');
});
it('keeps incomplete remote failure pending and does not write after Clear', async () => {
  const input = setup();
  input.process.mockRejectedValueOnce(new Error('Network interrupted'));
  await expect(processNativeAppTake({ ...input, mayWrite: () => false })).rejects.toThrow(
    'Network interrupted',
  );
  expect(input.authority.recordVerdict).not.toHaveBeenCalled();
  expect(input.onFailed).not.toHaveBeenCalled();
});
it('records a confirmed remote failure and offers its retained recording for Retry', async () => {
  const input = setup();
  input.authority.classifyCloud.mockReturnValueOnce('failure');
  input.process.mockRejectedValueOnce(new Error('Server unavailable'));
  await expect(processNativeAppTake(input)).rejects.toThrow('Server unavailable');
  expect(input.authority.recordVerdict).toHaveBeenCalledWith(input.id, 0, { kind: 'failure' });
  expect(input.onFailed).toHaveBeenCalledWith(
    expect.objectContaining({
      id: input.id,
      takeTracked: true,
      audioUrl: 'file:///cache/retained.m4a',
      status: 'failed',
    }),
    expect.any(Function),
  );
});

describe('Automatic speech fallback under the take authority', () => {
  const automatic = resolveDictationProfile(
    DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'automatic')!,
  );
  const byokContext: NativeTakeContext = {
    ...context,
    route: { provider: 'byok', inferenceRoute: undefined },
    profile: automatic,
  };

  it('ends the online attempt, runs a new local attempt and delivers its result', async () => {
    const input = setup();
    input.authority.classifyProvider.mockReturnValue('failure');
    input.process
      .mockRejectedValueOnce(
        Object.assign(new Error('offline'), { code: 'PROVIDER_NETWORK_ERROR' }),
      )
      .mockResolvedValueOnce({
        text: 'We met Monday.',
        originalText: 'we met monday',
        cleanupApplied: true,
        fusedCleanup: false,
        transcription: { text: 'We met Monday.', provider: 'local' as never, duration: 2, run: {} },
      } as never);
    await expect(
      processNativeAppTake({ ...input, context: byokContext, analyze: jest.fn(async () => null) }),
    ).resolves.toBe('delivered');
    expect(input.authority.recordVerdict).toHaveBeenNthCalledWith(1, input.id, 0, {
      kind: 'failure',
    });
    expect(input.authority.bindProvider).toHaveBeenLastCalledWith(input.id, 1, 'local');
    expect(input.process).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'local',
        guardedTake: { takeId: input.id, attempt: 1, usageIdentity: context.usageIdentity },
      }),
    );
    expect(input.authority.claimAppDelivery).toHaveBeenCalledWith(input.id, 'winner-42');
    expect(input.insert).toHaveBeenCalledWith('We met Monday.');
  });

  it('falls back before admission, when the authority holds no transfer to classify', async () => {
    const input = setup();
    input.authority.classifyProvider.mockReturnValue('pending');
    input.process
      .mockRejectedValueOnce(Object.assign(new Error('policy'), { code: 'POLICY_UNRESOLVED' }))
      .mockResolvedValueOnce({
        text: 'We met Monday.',
        originalText: 'we met monday',
        cleanupApplied: true,
        fusedCleanup: false,
        transcription: { text: 'We met Monday.', provider: 'local' as never, duration: 2, run: {} },
      } as never);
    await expect(
      processNativeAppTake({ ...input, context: byokContext, analyze: jest.fn(async () => null) }),
    ).resolves.toBe('delivered');
    expect(input.authority.recordVerdict).toHaveBeenNthCalledWith(1, input.id, 0, {
      kind: 'failure',
    });
    expect(input.authority.registerContinuation).toHaveBeenCalledTimes(1);
  });

  it('never falls back on an ambiguous failure the authority leaves unclassified', async () => {
    const input = setup();
    input.authority.classifyProvider.mockReturnValue('unclassified');
    input.process.mockRejectedValue(
      Object.assign(new Error('lost connection'), { code: 'PROVIDER_NETWORK_ERROR' }),
    );
    await expect(
      processNativeAppTake({ ...input, context: byokContext, analyze: jest.fn(async () => null) }),
    ).rejects.toThrow('lost connection');
    expect(input.authority.registerContinuation).not.toHaveBeenCalled();
    expect(input.process).toHaveBeenCalledTimes(1);
  });

  it('keeps the original failure when the authority cannot end the online attempt', async () => {
    const input = setup();
    input.authority.classifyProvider.mockReturnValue('pending');
    input.authority.recordVerdict.mockImplementation(() => {
      throw new Error('blocked');
    });
    input.process.mockRejectedValue(
      Object.assign(new Error('offline'), { code: 'PROVIDER_NETWORK_ERROR' }),
    );
    await expect(
      processNativeAppTake({ ...input, context: byokContext, analyze: jest.fn(async () => null) }),
    ).rejects.toThrow('offline');
    expect(input.authority.registerContinuation).not.toHaveBeenCalled();
    expect(input.process).toHaveBeenCalledTimes(1);
  });

  it('never falls back on a refusal Offline could not answer', async () => {
    const input = setup();
    input.authority.classifyProvider.mockReturnValue('failure');
    input.process.mockRejectedValue(Object.assign(new Error('bad'), { status: 400 }));
    await expect(
      processNativeAppTake({ ...input, context: byokContext, analyze: jest.fn(async () => null) }),
    ).rejects.toThrow('bad');
    expect(input.authority.registerContinuation).not.toHaveBeenCalled();
  });
});
// The captain chose seven-day retention for successful dictation audio (card "Keep audio from
// successful takes?"); the copy is made before settlement releases the take's own recording.
it('copies the retained recording aside before a successful take settles, and a copy failure never loses the take', async () => {
  const input = setup();
  const keepAudio = jest.fn(async (_uri: string) => {
    throw new Error('disk full');
  });
  await expect(processNativeAppTake({ ...input, keepAudio })).resolves.toBe('delivered');
  expect(keepAudio).toHaveBeenCalledWith('file:///cache/retained.m4a');
  expect(keepAudio.mock.invocationCallOrder[0]).toBeLessThan(
    input.authority.recordRecoveredSuccess.mock.invocationCallOrder[0],
  );
  expect(input.insert).toHaveBeenCalledWith('We met Monday.');
});
it('keeps no copy of a take whose transcription failed', async () => {
  const input = setup();
  input.process.mockRejectedValueOnce(new Error('provider refused'));
  const keepAudio = jest.fn(async () => undefined);
  await expect(processNativeAppTake({ ...input, keepAudio })).rejects.toThrow('provider refused');
  expect(keepAudio).not.toHaveBeenCalled();
});
