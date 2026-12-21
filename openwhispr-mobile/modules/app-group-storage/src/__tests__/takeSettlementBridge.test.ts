import { AppGroupStorage } from '../index';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => {
  const native = {
    createKeyboardCapture: jest.fn(),
    createAppCapture: jest.fn(),
    createFileTake: jest.fn(),
    startAppRecording: jest.fn(),
    stopAppRecording: jest.fn(),
    cancelAppCapture: jest.fn(),
    copyAppInitial: jest.fn(),
    claimAppDelivery: jest.fn(),
    getAppRecordingLevel: jest.fn(),
    startNativeRecording: jest.fn(),
    createTakeWithContext: jest.fn(),
    bindTakeContext: jest.fn(),
    migrateLegacyDirectWinner: jest.fn(() => 'imported'),
    listLiveTakes: jest.fn(),
    listBlockedTakes: jest.fn(() => ['cleared-take-42']),
    retainTakeAudio: jest.fn(),
    eraseDirectOutboxJob: jest.fn(),
    beginVerifiedAudioErasure: jest.fn(),
    finishVerifiedAudioErasure: jest.fn(),
    erasePendingTakeAudio: jest.fn(),
    readTakeAudio: jest.fn(),
    readTakeContext: jest.fn(),
    replaceTakeManifestAfterFallback: jest.fn(),
    bindTakeProvider: jest.fn(),
    listTakeRecoveryAttempts: jest.fn(),
    readTakeCompletion: jest.fn(),
    readTakeWinner: jest.fn(),
    acknowledgeTakeHistory: jest.fn(),
    cancelTake: jest.fn(),
    classifyTakeCloud: jest.fn(() => 'pending'),
    classifyTakeProvider: jest.fn(() => 'unclassified'),
    clearTakeRecords: jest.fn(),
    eraseCoveredDirectOutbox: jest.fn(),
    stageKeyboardTake: jest.fn(),
    copyInitialTake: jest.fn().mockResolvedValue(undefined),
    copyDeferredTake: jest.fn().mockResolvedValue(false),
    recordTakeVerdict: jest.fn(() => null),
    recordRecoveredTakeSuccess: jest.fn(() => null),
    abandonInterruptedTakeAttempt: jest.fn(() => null),
  };
  return {
    EventEmitter: class {},
    requireNativeModule: () => native,
    __native: native,
  };
});

const { __native: native } = jest.requireMock('expo');

beforeEach(() => jest.clearAllMocks());

it('passes each History snapshot and revision to the verified audio erasure boundary', async () => {
  const before =
    '[{"id":"1700000000000-abc","audioUrl":"file:///cache/transcript-audio/1700000000000-abc.m4a"}]';
  const after = '[{"id":"1700000000000-abc"}]';
  await AppGroupStorage.takeAuthority.beginVerifiedAudioErasure(
    '1700000000000-abc',
    'winner-42',
    before,
    'revision-before',
  );
  expect(native.beginVerifiedAudioErasure).toHaveBeenCalledWith(
    '1700000000000-abc',
    'winner-42',
    before,
    'revision-before',
  );
  await AppGroupStorage.takeAuthority.finishVerifiedAudioErasure(
    '1700000000000-abc',
    after,
    'revision-after',
  );
  expect(native.finishVerifiedAudioErasure).toHaveBeenCalledWith(
    '1700000000000-abc',
    after,
    'revision-after',
  );
  const begin = native.beginVerifiedAudioErasure;
  native.beginVerifiedAudioErasure = undefined;
  try {
    expect(() =>
      AppGroupStorage.takeAuthority.beginVerifiedAudioErasure(
        '1700000000000-abc',
        'winner-42',
        before,
        'revision-before',
      ),
    ).toThrow('Take authority is unavailable.');
  } finally {
    native.beginVerifiedAudioErasure = begin;
  }
});

it('passes the legacy direct record and its owner to the native migration boundary', () => {
  expect(
    AppGroupStorage.takeAuthority.migrateLegacyDirectWinner('1700000010000-report', 'account-1'),
  ).toBe('imported');
  expect(native.migrateLegacyDirectWinner).toHaveBeenCalledWith(
    '1700000010000-report',
    'account-1',
  );
  const migrate = native.migrateLegacyDirectWinner;
  native.migrateLegacyDirectWinner = undefined;
  try {
    expect(() =>
      AppGroupStorage.takeAuthority.migrateLegacyDirectWinner('1700000010000-report', 'account-1'),
    ).toThrow('Take authority is unavailable.');
  } finally {
    native.migrateLegacyDirectWinner = migrate;
  }
});

it('binds app capture, controls and delivery to the exact take and winner', async () => {
  native.createAppCapture.mockReturnValueOnce(42);
  native.startAppRecording.mockResolvedValueOnce(true);
  native.stopAppRecording.mockResolvedValueOnce(true);
  native.cancelAppCapture.mockResolvedValueOnce(true);
  native.copyAppInitial.mockResolvedValueOnce(true);
  native.claimAppDelivery.mockReturnValueOnce('We met Monday.');
  native.getAppRecordingLevel.mockReturnValueOnce(0.4);
  expect(AppGroupStorage.takeAuthority.createAppCapture('app-42', '{"source":"app"}')).toBe(42);
  expect(await AppGroupStorage.startAppRecording('app-42')).toBe(true);
  expect(AppGroupStorage.getAppRecordingLevel()).toBe(0.4);
  expect(await AppGroupStorage.stopAppRecording('app-42')).toBe(true);
  expect(await AppGroupStorage.takeAuthority.copyAppInitial('app-42', 'winner-1')).toBe(true);
  expect(AppGroupStorage.takeAuthority.claimAppDelivery('app-42', 'winner-1')).toBe(
    'We met Monday.',
  );
  expect(await AppGroupStorage.takeAuthority.cancelAppCapture('app-42')).toBe(true);
  expect(native.createAppCapture).toHaveBeenCalledWith('app-42', '{"source":"app"}');
  expect(native.startAppRecording).toHaveBeenCalledWith('app-42');
  expect(native.stopAppRecording).toHaveBeenCalledWith('app-42');
  expect(native.cancelAppCapture).toHaveBeenCalledWith('app-42');
  expect(native.copyAppInitial).toHaveBeenCalledWith('app-42', 'winner-1');
  expect(native.claimAppDelivery).toHaveBeenCalledWith('app-42', 'winner-1');
});

it('refuses app recording when the native capture bridge is unavailable', async () => {
  const start = native.startAppRecording;
  native.startAppRecording = undefined;
  try {
    await expect(AppGroupStorage.startAppRecording('app-42')).rejects.toThrow(
      'App capture authority is unavailable.',
    );
  } finally {
    native.startAppRecording = start;
  }
});

it('requires native direct-outbox erasure bound to the History snapshot it was proved against', async () => {
  await AppGroupStorage.takeAuthority.eraseCoveredDirectOutbox('[]', 'digest');
  expect(native.eraseCoveredDirectOutbox).toHaveBeenCalledWith('[]', 'digest');
  native.eraseCoveredDirectOutbox.mockRejectedValueOnce(new Error('erasure refused'));
  await expect(
    AppGroupStorage.takeAuthority.eraseCoveredDirectOutbox('[]', 'digest'),
  ).rejects.toThrow('erasure refused');
  const erase = native.eraseCoveredDirectOutbox;
  native.eraseCoveredDirectOutbox = undefined;
  try {
    await expect(
      AppGroupStorage.takeAuthority.eraseCoveredDirectOutbox('[]', 'digest'),
    ).rejects.toThrow('Direct outbox erasure is unavailable.');
  } finally {
    native.eraseCoveredDirectOutbox = erase;
  }
});

it('passes the interrupted take and ordinal to native authority', () => {
  expect(AppGroupStorage.takeAuthority.abandonInterruptedAttempt('take-42', 1)).toBeNull();
  expect(native.abandonInterruptedTakeAttempt).toHaveBeenCalledWith('take-42', 1);
  const abandon = native.abandonInterruptedTakeAttempt;
  native.abandonInterruptedTakeAttempt = undefined;
  try {
    expect(() => AppGroupStorage.takeAuthority.abandonInterruptedAttempt('take-42', 1)).toThrow(
      'Take authority is unavailable.',
    );
  } finally {
    native.abandonInterruptedTakeAttempt = abandon;
  }
});

it('passes the exact decoded transfer identities to native recovery settlement', () => {
  expect(
    AppGroupStorage.takeAuthority.recordRecoveredSuccess(
      'take-42',
      1,
      ['first', 'second'],
      '{"text":"hello"}',
    ),
  ).toBeNull();
  expect(native.recordRecoveredTakeSuccess).toHaveBeenCalledWith(
    'take-42',
    1,
    ['first', 'second'],
    '{"text":"hello"}',
  );
  const record = native.recordRecoveredTakeSuccess;
  native.recordRecoveredTakeSuccess = undefined;
  try {
    expect(() =>
      AppGroupStorage.takeAuthority.recordRecoveredSuccess('take-42', 1, ['first'], '{}'),
    ).toThrow('Take authority is unavailable.');
  } finally {
    native.recordRecoveredTakeSuccess = record;
  }
});

it('publishes the exact keyboard capture through native authority', () => {
  native.createKeyboardCapture.mockReturnValueOnce(42);
  expect(AppGroupStorage.takeAuthority.createKeyboardCapture('keyboard-42')).toBe(42);
  expect(native.createKeyboardCapture).toHaveBeenCalledWith('keyboard-42');
});

it('refuses keyboard capture publication when native authority is unavailable', () => {
  const create = native.createKeyboardCapture;
  native.createKeyboardCapture = undefined;
  try {
    expect(() => AppGroupStorage.takeAuthority.createKeyboardCapture('keyboard-42')).toThrow(
      'Capture authority is unavailable.',
    );
  } finally {
    native.createKeyboardCapture = create;
  }
});

it('propagates a refused native keyboard capture publication', () => {
  native.createKeyboardCapture.mockImplementationOnce(() => {
    throw new Error('owner unavailable');
  });
  expect(() => AppGroupStorage.takeAuthority.createKeyboardCapture('keyboard-42')).toThrow(
    'owner unavailable',
  );
});

it('starts native recording for the exact published keyboard take', () => {
  native.startNativeRecording.mockReturnValueOnce(true);
  expect(AppGroupStorage.startNativeRecording('keyboard-42')).toBe(true);
  expect(native.startNativeRecording).toHaveBeenCalledWith('keyboard-42');
});

it('creates a selected-file take with its captured context', () => {
  native.createFileTake.mockReturnValueOnce(42);
  expect(AppGroupStorage.takeAuthority.createFileTake('file-42', '{"source":"upload"}')).toBe(42);
  expect(native.createFileTake).toHaveBeenCalledWith('file-42', '{"source":"upload"}');
});

it('creates a take with the captured context intact', () => {
  const context = '{"provider":"cloud","language":"en","clientTranscriptionId":"recording-42"}';
  AppGroupStorage.takeAuthority.createWithContext('take-42', context);
  expect(native.createTakeWithContext).toHaveBeenCalledWith('take-42', context);
});

it('binds the captured settings to the native-born take', () => {
  const context = '{"provider":"cloud","language":"en","clientTranscriptionId":"recording-42"}';
  AppGroupStorage.takeAuthority.bindContext('take-42', context);
  expect(native.bindTakeContext).toHaveBeenCalledWith('take-42', context);
});

it('uses the native authority to enumerate live takes and read each context', () => {
  AppGroupStorage.takeAuthority.listLive();
  AppGroupStorage.takeAuthority.readContext('take-42');
  expect(native.listLiveTakes).toHaveBeenCalledTimes(1);
  expect(native.readTakeContext).toHaveBeenCalledWith('take-42');
});

it('retains and reads audio through the exact take authority', async () => {
  native.retainTakeAudio.mockResolvedValueOnce('file:///cache/take-42.m4a');
  native.readTakeAudio.mockReturnValueOnce('file:///cache/take-42.m4a');
  await expect(
    AppGroupStorage.takeAuthority.retainAudio('take-42', 'file:///recording.m4a', 'm4a'),
  ).resolves.toBe('file:///cache/take-42.m4a');
  expect(native.retainTakeAudio).toHaveBeenCalledWith(
    'take-42',
    'file:///recording.m4a',
    'm4a',
    false,
  );
  await AppGroupStorage.takeAuthority.retainAudio('take-42', 'file:///selected.m4a', 'm4a', true);
  expect(native.retainTakeAudio).toHaveBeenCalledWith(
    'take-42',
    'file:///selected.m4a',
    'm4a',
    true,
  );
  expect(AppGroupStorage.takeAuthority.readAudio('take-42')).toBe('file:///cache/take-42.m4a');
});

it('erases one direct outbox job only through the native proof', async () => {
  native.eraseDirectOutboxJob.mockResolvedValueOnce(true);
  await expect(
    AppGroupStorage.takeAuthority.eraseDirectOutboxJob('100-job', '[]', 'digest'),
  ).resolves.toBeUndefined();
  expect(native.eraseDirectOutboxJob).toHaveBeenCalledWith('100-job', '[]', 'digest');
  native.eraseDirectOutboxJob.mockRejectedValueOnce(new Error('audio still owned'));
  await expect(
    AppGroupStorage.takeAuthority.eraseDirectOutboxJob('100-job', '[]', 'digest'),
  ).rejects.toThrow('audio still owned');
});

it('returns refused covered-audio identities from native erasure', async () => {
  native.erasePendingTakeAudio.mockResolvedValueOnce(['take-42']);
  await expect(AppGroupStorage.takeAuthority.erasePendingAudio('[]', 'digest')).resolves.toEqual([
    'take-42',
  ]);
  expect(native.erasePendingTakeAudio).toHaveBeenCalledWith('[]', 'digest');
});

it('reads blocked take identities through the native authority', () => {
  expect(AppGroupStorage.takeAuthority.listBlocked(['1700000000000-legacy'])).toEqual([
    'cleared-take-42',
  ]);
  expect(native.listBlockedTakes).toHaveBeenCalledWith(['1700000000000-legacy']);
});

it('reads each pending attempt and its exact transfer identities for recovery', () => {
  const attempts = [
    {
      ordinal: 1,
      provider: 'cloud',
      expectedUnits: ['whole'],
      transfers: [{ unit: 'whole', transferId: 'transfer-42', completed: true }],
    },
  ];
  native.listTakeRecoveryAttempts.mockReturnValueOnce(attempts);
  expect(AppGroupStorage.takeAuthority.listRecoveryAttempts('take-42')).toEqual(attempts);
  expect(native.listTakeRecoveryAttempts).toHaveBeenCalledWith('take-42');
});

it('refuses recovery enumeration without the native authority', () => {
  const list = native.listTakeRecoveryAttempts;
  native.listTakeRecoveryAttempts = undefined;
  try {
    expect(() => AppGroupStorage.takeAuthority.listRecoveryAttempts('take-42')).toThrow(
      'Take authority is unavailable.',
    );
  } finally {
    native.listTakeRecoveryAttempts = list;
  }
});

it('binds the exact attempt to the provider that ran', () => {
  AppGroupStorage.takeAuthority.bindProvider('take-42', 1, 'byok');
  expect(native.bindTakeProvider).toHaveBeenCalledWith('take-42', 1, 'byok');
});

it('forwards the fallback source and replacement manifest to the native authority', () => {
  AppGroupStorage.takeAuthority.replaceManifestAfterFallback('take-42', 1, 'transfer-42', [
    'chunk-0',
    'chunk-1',
  ]);
  expect(native.replaceTakeManifestAfterFallback).toHaveBeenCalledWith(
    'take-42',
    1,
    'transfer-42',
    ['chunk-0', 'chunk-1'],
  );
});

it('forwards exact completion and winner acknowledgement identities', () => {
  AppGroupStorage.takeAuthority.readCompletion('take-42', 1, 'transfer-42');
  AppGroupStorage.takeAuthority.readWinner('take-42');
  AppGroupStorage.takeAuthority.acknowledgeHistory('take-42', 'winner-version-42');
  expect(native.readTakeCompletion).toHaveBeenCalledWith('take-42', 1, 'transfer-42');
  expect(native.readTakeWinner).toHaveBeenCalledWith('take-42');
  expect(native.acknowledgeTakeHistory).toHaveBeenCalledWith('take-42', 'winner-version-42');
});

it('cancels the exact take through the native authority', () => {
  AppGroupStorage.takeAuthority.cancel('take-42');
  expect(native.cancelTake).toHaveBeenCalledWith('take-42');
});

it('reads the native classification for the exact attempt', () => {
  expect(AppGroupStorage.takeAuthority.classifyCloud('take-42', 1)).toBe('pending');
  expect(native.classifyTakeCloud).toHaveBeenCalledWith('take-42', 1);
});

it('reads provider classification for the exact take and attempt', () => {
  native.classifyTakeProvider.mockReturnValueOnce('silence');
  expect(AppGroupStorage.takeAuthority.classifyProvider('take-42', 1)).toBe('silence');
  expect(native.classifyTakeProvider).toHaveBeenCalledWith('take-42', 1);
});

it('fails closed when an older native build lacks provider classification', () => {
  const classify = native.classifyTakeProvider;
  native.classifyTakeProvider = undefined;
  try {
    expect(() => AppGroupStorage.takeAuthority.classifyProvider('take-42', 1)).toThrow(
      'Take authority is unavailable.',
    );
  } finally {
    native.classifyTakeProvider = classify;
  }
});

it('stages the exact keyboard take and winner through native authority', () => {
  AppGroupStorage.takeAuthority.stageKeyboardDelivery('keyboard-take-42', 'winner-version-1');
  expect(native.stageKeyboardTake).toHaveBeenCalledWith('keyboard-take-42', 'winner-version-1');
});

it('holds keyboard delivery when native staging is unavailable or refused', () => {
  const stage = native.stageKeyboardTake;
  native.stageKeyboardTake = undefined;
  try {
    expect(() =>
      AppGroupStorage.takeAuthority.stageKeyboardDelivery('keyboard-take-42', 'winner-version-1'),
    ).toThrow('Take authority is unavailable.');
  } finally {
    native.stageKeyboardTake = stage;
  }
  native.stageKeyboardTake.mockImplementationOnce(() => {
    throw new Error('owner changed');
  });
  expect(() =>
    AppGroupStorage.takeAuthority.stageKeyboardDelivery('keyboard-take-42', 'winner-version-1'),
  ).toThrow('owner changed');
});

it('uses separate native copy commands for the exact take and winner', async () => {
  await AppGroupStorage.takeAuthority.copyInitial('keyboard-take-42', 'winner-version-1');
  await expect(
    AppGroupStorage.takeAuthority.copyDeferred('keyboard-take-42', 'winner-version-1'),
  ).resolves.toBe(false);
  expect(native.copyInitialTake).toHaveBeenCalledWith('keyboard-take-42', 'winner-version-1');
  expect(native.copyDeferredTake).toHaveBeenCalledWith('keyboard-take-42', 'winner-version-1');
});

it('fails closed when a native copy command is unavailable', async () => {
  const initial = native.copyInitialTake;
  const deferred = native.copyDeferredTake;
  native.copyInitialTake = undefined;
  native.copyDeferredTake = undefined;
  try {
    await expect(AppGroupStorage.takeAuthority.copyInitial('take', 'winner')).rejects.toThrow(
      'Take authority is unavailable.',
    );
    await expect(AppGroupStorage.takeAuthority.copyDeferred('take', 'winner')).rejects.toThrow(
      'Take authority is unavailable.',
    );
  } finally {
    native.copyInitialTake = initial;
    native.copyDeferredTake = deferred;
  }
});

it('commits Clear through the native authority', () => {
  const history =
    '[{"id":"1700000000000-abc","audioUrl":"file:///cache/transcript-audio/1700000000000-abc.m4a"}]';
  AppGroupStorage.takeAuthority.clear(history);
  expect(native.clearTakeRecords).toHaveBeenCalledWith(history);
});

it('refuses Clear if native authority is absent or cannot commit', () => {
  const clear = native.clearTakeRecords;
  native.clearTakeRecords = undefined;
  try {
    expect(() => AppGroupStorage.takeAuthority.clear('[]')).toThrow(
      'Take authority is unavailable.',
    );
  } finally {
    native.clearTakeRecords = clear;
  }
  native.clearTakeRecords.mockImplementationOnce(() => {
    throw new Error('journal locked');
  });
  expect(() => AppGroupStorage.takeAuthority.clear('[]')).toThrow('journal locked');
});

it('submits a success with its complete payload and identity', () => {
  AppGroupStorage.takeAuthority.recordVerdict('take-42', 1, {
    kind: 'success',
    payload: '{"text":"Hello","original":"hello"}',
  });
  expect(native.recordTakeVerdict).toHaveBeenCalledWith(
    'take-42',
    1,
    'success',
    '{"text":"Hello","original":"hello"}',
  );
});

it('submits silence without inventing a payload', () => {
  AppGroupStorage.takeAuthority.recordVerdict('take-42', 0, { kind: 'silence' });
  expect(native.recordTakeVerdict).toHaveBeenCalledWith('take-42', 0, 'silence', null);
});
