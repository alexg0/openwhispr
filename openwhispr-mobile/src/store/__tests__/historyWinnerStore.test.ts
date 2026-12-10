jest.mock('expo-sqlite/localStorage/install', () => ({}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, value: string) => `sha256:${value}`,
}));
jest.mock('@/services/providers/ProviderCredentials', () => ({
  clearProviderCredentials: jest.fn(),
}));
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
const mockListPendingProviderRecoveryJobs = jest.fn((): unknown[] => []);
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  listPendingProviderRecoveryJobs: () => mockListPendingProviderRecoveryJobs(),
  clearKeyboardProviderRecovery: jest.fn(),
  decodeKeyboardInferenceRoute: jest.requireActual('@/lib/keyboardInferenceRoute')
    .decodeKeyboardInferenceRoute,
}));
const mockFinishRecovered = jest.fn();
jest.mock('@/lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: jest.fn(),
  finishRecoveredTranscription: (...args: unknown[]) => mockFinishRecovered(...args),
}));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => ({ isInitialized: true, user: { id: 'user-42', isAnonymous: false } }),
  },
}));
jest.mock('@/lib/transcriptAudio', () => ({
  deleteManagedTranscriptAudio: jest.fn(async () => undefined),
  garbageCollectTranscriptAudio: jest.fn(async () => undefined),
  isManagedTranscriptAudioUri: () => false,
  isWavAudioFile: () => false,
  retainTranscriptAudio: jest.fn(),
  RETAINED_AUDIO_MAX_AGE_MS: 172800000,
  transcriptAudioExists: jest.fn(),
}));
jest.mock('@/lib/appsflyer', () => ({ logTranscriptionCompleted: jest.fn() }));
jest.mock('../../../modules/audio-tools/src', () => ({ AudioTools: {} }));
const mockReadWinner = jest.fn();
const mockAcknowledgeHistory = jest.fn();
const mockReleaseAudio = jest.fn(async (_id: string, _version: string) => true);
const mockBeginVerifiedAudioErasure = jest.fn(async (..._args: unknown[]) => undefined);
const mockFinishVerifiedAudioErasure = jest.fn(async (..._args: unknown[]) => true);
const mockListLive = jest.fn((): string[] => []);
const mockLegacyIDs = jest.fn((): string[] => []);
const mockMigrateLegacy = jest.fn();
const mockLegacyUnattributed = jest.fn(() => false);
const mockRetireLegacy = jest.fn();
const mockListBlocked = jest.fn((_historyIds: string[] = []): string[] => []);
const mockListRecoveryAttempts = jest.fn();
const mockReadContext = jest.fn();
const mockReadAudio = jest.fn();
const mockClassifyCloud = jest.fn();
const mockClassifyProvider = jest.fn();
const mockRecordVerdict = jest.fn();
const mockAbandonInterruptedAttempt = jest.fn();
const mockReadCompletion = jest.fn();
const mockRecordRecoveredSuccess = jest.fn();
const mockErasePendingAudio = jest.fn(async (): Promise<string[]> => []);
jest.mock('../../../modules/app-group-storage/src', () => ({
  APP_GROUP_KEYS: {},
  AppGroupStorage: {
    getItem: () => null,
    takeAuthority: {
      listLive: () => mockListLive(),
      listLegacyRecoveryIDs: () => mockLegacyIDs(),
      migrateLegacyHandoffWinner: (id: string) => mockMigrateLegacy(id),
      isLegacyUnattributed: () => mockLegacyUnattributed(),
      retireLegacyHandoffWinner: (id: string, version: string) => mockRetireLegacy(id, version),
      listBlocked: (historyIds: string[] = []) => mockListBlocked(historyIds),
      listRecoveryAttempts: (...args: unknown[]) => mockListRecoveryAttempts(...args),
      readContext: (...args: unknown[]) => mockReadContext(...args),
      readAudio: (...args: unknown[]) => mockReadAudio(...args),
      classifyCloud: (...args: unknown[]) => mockClassifyCloud(...args),
      classifyProvider: (...args: unknown[]) => mockClassifyProvider(...args),
      recordVerdict: (...args: unknown[]) => mockRecordVerdict(...args),
      abandonInterruptedAttempt: (...args: unknown[]) => mockAbandonInterruptedAttempt(...args),
      readCompletion: (...args: unknown[]) => mockReadCompletion(...args),
      recordRecoveredSuccess: (...args: unknown[]) => mockRecordRecoveredSuccess(...args),
      erasePendingAudio: () => mockErasePendingAudio(),
      readWinner: (...args: unknown[]) => mockReadWinner(...args),
      acknowledgeHistory: (...args: unknown[]) => mockAcknowledgeHistory(...args),
      releaseAudio: (id: string, version: string) => mockReleaseAudio(id, version),
      beginVerifiedAudioErasure: (...args: unknown[]) => mockBeginVerifiedAudioErasure(...args),
      finishVerifiedAudioErasure: (...args: unknown[]) => mockFinishVerifiedAudioErasure(...args),
    },
  },
}));

import { Buffer } from 'buffer';
import { Platform } from 'react-native';
import { StorageService } from '@/services/storage/StorageService';
import { garbageCollectTranscriptAudio } from '@/lib/transcriptAudio';
import { withActiveProviderJob } from '@/lib/providerJobActivity';
import type { Transcript } from '@/types';
import { useTranscriptStore } from '../useTranscriptStore';

const row: Transcript = {
  id: 'take-42',
  text: 'We met Monday.',
  originalText: 'we met monday',
  run: { speechModel: 'whisper-1', transcribeMs: 1200 },
  createdAt: 1731000000000,
  updatedAt: 1731000001500,
  provider: 'cloud',
  status: 'completed',
};
const winner = {
  ordinal: 0,
  version: 'winner-42',
  silent: false,
  historyAcknowledged: false,
  payload: JSON.stringify(row),
};
let values: Map<string, string>;

beforeEach(() => {
  jest.clearAllMocks();
  mockLegacyIDs.mockReset().mockReturnValue([]);
  mockLegacyUnattributed.mockReset().mockReturnValue(false);
  mockAcknowledgeHistory.mockReset();
  mockRecordRecoveredSuccess.mockReset();
  mockReadCompletion.mockReset();
  mockFinishRecovered.mockReset();
  values = new Map();
  Object.defineProperty(global, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  mockReadContext.mockReset().mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  mockReadWinner.mockReturnValue(winner);
  mockListLive.mockReset().mockReturnValue([]);
  mockListBlocked.mockReset().mockReturnValue([]);
  mockListRecoveryAttempts.mockReset().mockReturnValue([]);
  mockClassifyCloud.mockReset().mockReturnValue('pending');
  mockClassifyProvider.mockReset().mockReturnValue('pending');
  mockRecordVerdict.mockReset();
  mockAbandonInterruptedAttempt.mockReset().mockImplementation(() => {
    throw new Error('transfer still active');
  });
  mockListPendingProviderRecoveryJobs.mockReturnValue([]);
  useTranscriptStore.setState({
    transcripts: [],
    currentTranscript: null,
    isLoading: false,
    isLoaded: true,
    error: null,
  });
});

it('imports an unattributed legacy handoff without replacing an existing History row', async () => {
  const id = 'take-42';
  mockLegacyIDs.mockReturnValue([id]);
  mockListLive.mockReturnValue([id]);
  mockLegacyUnattributed.mockReturnValue(true);
  mockReadContext.mockReturnValue('{"legacyUnattributed":true}');
  mockReadWinner.mockReturnValue({ ...winner, historyAcknowledged: false });
  mockAcknowledgeHistory.mockImplementation(() => {
    mockReadWinner.mockReturnValue({ ...winner, historyAcknowledged: true });
  });
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockMigrateLegacy).toHaveBeenCalledWith(id);
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({ id, text: 'We met Monday.', originalText: 'we met monday' }),
  ]);
  expect(mockRetireLegacy).not.toHaveBeenCalled();

  mockMigrateLegacy.mockClear();
  useTranscriptStore.setState({ isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockMigrateLegacy).not.toHaveBeenCalled();
});

it('keeps unclassified legacy recordings out of the iOS orphan sweep', async () => {
  mockLegacyIDs.mockReturnValue(['1731000000000-keyboard']);
  mockMigrateLegacy.mockReturnValue('absent');
  mockListLive.mockReturnValue([]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockMigrateLegacy).toHaveBeenCalledWith('1731000000000-keyboard');
  expect(garbageCollectTranscriptAudio).not.toHaveBeenCalled();
});

it('continues the existing orphan sweep on Android', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  try {
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    await useTranscriptStore.getState().loadTranscripts();
    expect(garbageCollectTranscriptAudio).toHaveBeenCalled();
  } finally {
    if (descriptor) Object.defineProperty(Platform, 'OS', descriptor);
  }
});

it('reconciles interrupted attempts but keeps an admitted in-flight transfer pending', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      expectedUnits: ['whole'],
      transfers: [{ unit: 'whole', transferId: 'transfer-42', completed: false }],
    },
  ]);
  mockReadAudio.mockReturnValue(null);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockAbandonInterruptedAttempt).toHaveBeenCalledWith(id, 0);
  expect(mockRecordVerdict).not.toHaveBeenCalled();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
});

it('unlocks and saves a later winner after an interrupted earlier attempt is abandoned', async () => {
  const id = row.id;
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    { ordinal: 0, provider: 'local', expectedUnits: null, transfers: [] },
  ]);
  mockAbandonInterruptedAttempt.mockImplementation(() => {
    mockReadWinner.mockReturnValue(winner);
    return 1;
  });
  mockAcknowledgeHistory.mockReturnValue(undefined);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockAbandonInterruptedAttempt).toHaveBeenCalledWith(id, 0);
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({ id, text: 'We met Monday.' }),
  ]);
  expect(mockAcknowledgeHistory).toHaveBeenCalledWith(id, 'winner-42');
});

it('keeps another account’s native winner and pending recording out of History', async () => {
  mockListLive.mockReturnValue(['take-42']);
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'other-account', isAnonymous: false },
    }),
  );
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(mockReadWinner).not.toHaveBeenCalled();
  expect(mockAcknowledgeHistory).not.toHaveBeenCalled();
  expect(mockReleaseAudio).not.toHaveBeenCalled();
  expect(await useTranscriptStore.getState().saveTakeWinner('take-42')).toBe(false);
});

it('reconstructs a native pending keyboard take for Retry after restart', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      expectedUnits: ['whole'],
      transfers: [{ unit: 'whole', transferId: 'transfer-42', completed: false }],
    },
  ]);
  mockReadAudio.mockReturnValue('file:///retained/recording.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
      tone: 'raw',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({
      id,
      jobId: id,
      takeTracked: true,
      audioUrl: 'file:///retained/recording.m4a',
      status: 'failed',
      provider: 'cloud',
      createdAt: 1731000000000,
    }),
  ]);
  expect(await StorageService.getTranscripts()).toEqual(useTranscriptStore.getState().transcripts);
  expect(mockErasePendingAudio).toHaveBeenCalled();
});

it('reconstructs a pending app recording for Retry after restart', async () => {
  const id = '1731000000000-app';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      expectedUnits: ['whole'],
      transfers: [{ unit: 'whole', transferId: 'transfer-42', completed: false }],
    },
  ]);
  mockReadAudio.mockReturnValue('file:///retained/recording.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'app',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({
      id,
      takeTracked: true,
      requestContext: 'recording',
      keyboardTone: undefined,
      audioUrl: 'file:///retained/recording.m4a',
      status: 'failed',
    }),
  ]);
});

it('reconstructs a selected file for Retry with its file context after restart', async () => {
  const id = '1731000000000-file';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      expectedUnits: ['whole'],
      transfers: [{ unit: 'whole', transferId: 'transfer-42', completed: false }],
    },
  ]);
  mockReadAudio.mockReturnValue('file:///retained/selected.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'upload',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: 'es',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({
      id,
      takeTracked: true,
      requestContext: 'file',
      audioUrl: 'file:///retained/selected.m4a',
      status: 'failed',
    }),
  ]);
});

it('settles a decoded background upload after History loads, then saves and acknowledges it', async () => {
  const id = '1731000000000-app';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  const attempt = {
    ordinal: 0,
    provider: 'cloud',
    expectedUnits: ['whole'],
    transfers: [
      { unit: 'whole', transferId: 'transfer-42', completed: true, purpose: 'cloudFused' },
    ],
  };
  mockListRecoveryAttempts.mockReturnValue([attempt]);
  mockReadAudio.mockReturnValue('file:///retained/recording.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'app',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: true,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  mockClassifyCloud.mockReturnValue('needsProcessing');
  mockReadCompletion.mockReturnValue(
    JSON.stringify({
      status: 200,
      body: Buffer.from(
        JSON.stringify({
          text: 'We met Monday.',
          originalText: 'we met monday',
          cleanupApplied: true,
        }),
      ).toString('base64'),
    }),
  );
  mockFinishRecovered.mockImplementation(async (_request, recovered) => ({
    text: recovered.transcription.text,
    originalText: recovered.transcription.originalText,
    transcription: recovered.transcription,
    cleanupApplied: true,
    fusedCleanup: true,
  }));
  mockRecordRecoveredSuccess.mockImplementation((_id, ordinal, _ids, payload) => {
    mockReadWinner.mockReturnValue({
      ordinal,
      version: 'winner-42',
      silent: false,
      historyAcknowledged: false,
      payload,
    });
    return ordinal;
  });
  let acknowledged!: () => void;
  const ack = new Promise<void>((resolve) => {
    acknowledged = resolve;
  });
  mockAcknowledgeHistory.mockImplementation(() => acknowledged());
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  await ack;
  expect(mockRecordRecoveredSuccess).toHaveBeenCalledWith(
    id,
    0,
    ['transfer-42'],
    expect.any(String),
  );
  expect(await StorageService.getTranscripts()).toEqual([
    expect.objectContaining({
      id,
      text: 'We met Monday.',
      originalText: 'we met monday',
      status: 'completed',
      takeWinnerVersion: 'winner-42',
    }),
  ]);
  expect(mockAcknowledgeHistory).toHaveBeenCalledWith(id, 'winner-42');
});

it('settles a confirmed original failure and saves the earlier eligible Retry after restart', async () => {
  const id = '1731000000000-recording';
  const recovered = { ...winner, ordinal: 1, payload: JSON.stringify({ ...row, id }) };
  let resolved = false;
  mockListLive.mockReturnValue([id]);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      transfers: [{ unit: 'whole', transferId: 'original-transfer', completed: true }],
    },
  ]);
  mockReadWinner.mockImplementation(() => (resolved ? recovered : null));
  mockClassifyCloud.mockReturnValue('failure');
  mockRecordVerdict.mockImplementation(() => {
    resolved = true;
  });
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockClassifyCloud).toHaveBeenCalledWith(id, 0);
  expect(mockRecordVerdict).toHaveBeenCalledWith(id, 0, { kind: 'failure' });
  expect(useTranscriptStore.getState().transcripts).toEqual([
    expect.objectContaining({ id, text: 'We met Monday.' }),
  ]);
  expect(mockAcknowledgeHistory).toHaveBeenCalledWith(id, recovered.version);
});

it('settles a confirmed own-key failure through the provider classifier after restart', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'byok',
      transfers: [{ unit: 'whole', transferId: 'provider-transfer', completed: true }],
    },
  ]);
  mockClassifyProvider.mockReturnValue('failure');
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockClassifyProvider).toHaveBeenCalledWith(id, 0);
  expect(mockRecordVerdict).toHaveBeenCalledWith(id, 0, { kind: 'failure' });
  expect(mockClassifyCloud).not.toHaveBeenCalled();
});

it('removes a failed row when the native Cloud classifier confirms silence after restart', async () => {
  const id = '1731000000000-recording';
  const silent = { ordinal: 0, version: 'silent-winner', silent: true, historyAcknowledged: false };
  let resolved = false;
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockImplementation(() => (resolved ? silent : null));
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      transfers: [{ unit: 'whole', transferId: 'silent-transfer', completed: true }],
    },
  ]);
  mockClassifyCloud.mockReturnValue('silence');
  mockRecordVerdict.mockImplementation(() => {
    resolved = true;
  });
  await StorageService.saveTranscripts([
    { ...row, id, text: '', status: 'failed', takeTracked: true },
  ]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockRecordVerdict).toHaveBeenCalledWith(id, 0, { kind: 'silence' });
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(await StorageService.getTranscripts()).toEqual([]);
});

it('does not settle a transfer while its take is still processing in this app', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([
    {
      ordinal: 0,
      provider: 'cloud',
      transfers: [{ unit: 'whole', transferId: 'original-transfer', completed: true }],
    },
  ]);
  mockClassifyCloud.mockReturnValue('failure');
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await withActiveProviderJob(id, () => useTranscriptStore.getState().loadTranscripts());
  expect(mockClassifyCloud).not.toHaveBeenCalled();
  expect(mockAbandonInterruptedAttempt).not.toHaveBeenCalled();
  expect(mockRecordVerdict).not.toHaveBeenCalled();
});

it('does not invent a failed take for an unfinished capture with no attempt', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValue([id]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([{ ordinal: 0, transfers: [] }]);
  mockReadAudio.mockReturnValue('file:///retained/recording.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
      tone: 'raw',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
});

it('does not restore a pending take covered while its restart row is being built', async () => {
  const id = '1731000000000-recording';
  mockListLive.mockReturnValueOnce([id]).mockReturnValueOnce([]);
  mockReadWinner.mockReturnValue(null);
  mockListRecoveryAttempts.mockReturnValue([{ ordinal: 0, provider: 'cloud', transfers: [] }]);
  mockReadAudio.mockReturnValue('file:///retained/recording.m4a');
  mockReadContext.mockReturnValue(
    JSON.stringify({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
      tone: 'raw',
      translationTarget: null,
      language: 'en',
      localModel: null,
      cleanupEnabled: false,
      usageIdentity: { userId: 'user-42', isAnonymous: false },
    }),
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(await StorageService.getTranscripts()).toEqual([]);
});

it('commits the winner through the History store and publishes the readback', async () => {
  expect(await useTranscriptStore.getState().saveTakeWinner('take-42')).toBe(true);
  const expected = [{ ...row, retryCount: 0, takeWinnerVersion: 'winner-42' }];
  expect(await StorageService.getTranscripts()).toEqual(expected);
  expect(useTranscriptStore.getState().transcripts).toEqual(expected);
  expect(mockAcknowledgeHistory).toHaveBeenCalledWith('take-42', 'winner-42');
});

it('releases the exact winning audio only after History acknowledges it', async () => {
  mockAcknowledgeHistory.mockImplementationOnce(() => {
    mockReadWinner.mockReturnValue({ ...winner, historyAcknowledged: true });
  });
  expect(await useTranscriptStore.getState().saveTakeWinner('take-42')).toBe(true);
  expect(mockBeginVerifiedAudioErasure).toHaveBeenCalledWith(
    'take-42',
    'winner-42',
    expect.any(String),
    expect.any(String),
  );
  expect(mockBeginVerifiedAudioErasure.mock.invocationCallOrder[0]).toBeGreaterThan(
    mockAcknowledgeHistory.mock.invocationCallOrder[0],
  );
});

it('retries retained audio release when an acknowledged winner is loaded again', async () => {
  await StorageService.saveTranscripts([{ ...row, takeWinnerVersion: 'winner-42' }]);
  mockListLive.mockReturnValue(['take-42']);
  mockReadWinner.mockReturnValue({ ...winner, historyAcknowledged: true });
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockBeginVerifiedAudioErasure).toHaveBeenCalledWith(
    'take-42',
    'winner-42',
    expect.any(String),
    expect.any(String),
  );
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual(['take-42']);
});

it('removes a failed row for a settled silent take after restart', async () => {
  const failed = {
    ...row,
    takeTracked: true,
    status: 'failed' as const,
    text: '',
    audioUrl: 'file:///take-42.m4a',
  };
  const other = { ...row, id: 'take-43', retryCount: 0 };
  await StorageService.saveTranscripts([failed, other]);
  mockListLive.mockReturnValue(['take-42']);
  mockReadWinner.mockReturnValue({
    ...winner,
    silent: true,
    historyAcknowledged: false,
    payload: null,
  });
  useTranscriptStore.setState({
    transcripts: [failed, other],
    currentTranscript: failed,
    isLoaded: false,
  });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockBeginVerifiedAudioErasure).toHaveBeenCalledWith(
    'take-42',
    'winner-42',
    expect.any(String),
    expect.any(String),
  );
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
  expect(useTranscriptStore.getState().transcripts).toEqual([other]);
  expect(await StorageService.getTranscripts()).toEqual([other]);
});

it('leaves the visible History unchanged when readback refuses the winner', async () => {
  const read = jest.spyOn(StorageService, 'getTranscripts').mockResolvedValueOnce([]);
  try {
    await expect(useTranscriptStore.getState().saveTakeWinner('take-42')).rejects.toThrow(
      'History did not retain',
    );
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockAcknowledgeHistory).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

it('does nothing when no winner is available', async () => {
  mockReadWinner.mockReturnValue(null);
  expect(await useTranscriptStore.getState().saveTakeWinner('take-42')).toBe(false);
  expect(await StorageService.getTranscripts()).toEqual([]);
  expect(mockAcknowledgeHistory).not.toHaveBeenCalled();
});

it('reconciles a saved winner after acknowledgement failed and History reloads', async () => {
  mockAcknowledgeHistory.mockImplementationOnce(() => {
    throw new Error('Authority unavailable');
  });
  await expect(useTranscriptStore.getState().saveTakeWinner('take-42')).rejects.toThrow(
    'Authority unavailable',
  );
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  expect(await useTranscriptStore.getState().saveTakeWinner('take-42')).toBe(true);
  expect(await StorageService.getTranscripts()).toEqual([
    { ...row, retryCount: 0, takeWinnerVersion: 'winner-42' },
  ]);
  expect(mockAcknowledgeHistory).toHaveBeenCalledTimes(2);
});

it('keeps covered legacy History hidden after a failed erase and relaunch', async () => {
  const old = {
    ...row,
    id: '1700000000000-old',
    jobId: '1700000001500-old-job',
    text: 'An older dictation.',
  };
  const newer = {
    ...row,
    id: '1700000003000-new',
    jobId: '1700000003000-new',
    text: 'A newer dictation.',
  };
  await StorageService.saveTranscripts([old, newer]);
  mockListBlocked.mockReturnValue([old.id]);
  useTranscriptStore.setState({ transcripts: [], currentTranscript: old, isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(mockListBlocked).toHaveBeenCalledWith([old.id, old.jobId, newer.id, newer.jobId]);
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual([newer.id]);
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
  expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([newer.id]);
  await StorageService.saveTranscripts([old, newer]);
  mockListBlocked.mockReturnValue([old.jobId]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual([newer.id]);
});

it('retries erasing covered legacy History after a refused storage write', async () => {
  const old = { ...row, id: '1700000000000-old', jobId: '1700000000000-old' };
  await StorageService.saveTranscripts([old]);
  mockListBlocked.mockReturnValue([old.id]);
  const save = jest
    .spyOn(StorageService, 'saveTranscripts')
    .mockRejectedValueOnce(new Error('disk full'));
  useTranscriptStore.setState({ transcripts: [], currentTranscript: null, isLoaded: false });
  try {
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().isLoaded).toBe(false);
    expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([old.id]);
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(await StorageService.getTranscripts()).toEqual([]);
  } finally {
    save.mockRestore();
  }
});

it('loads existing History before saving a winner after launch', async () => {
  const other: Transcript = { ...row, id: 'take-43', text: 'Other take.' };
  await StorageService.saveTranscripts([other]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().saveTakeWinner('take-42');
  expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([
    'take-42',
    'take-43',
  ]);
});

it('hides a fenced tracked failed take while keeping a live one', async () => {
  const covered: Transcript = {
    ...row,
    takeTracked: true,
    status: 'failed',
    text: '',
    audioUrl: 'file:///audio/covered.m4a',
  };
  const live: Transcript = { ...covered, id: 'take-43', audioUrl: 'file:///audio/live.m4a' };
  await StorageService.saveTranscripts([covered, live]);
  mockListLive.mockReturnValue(['take-43']);
  mockReadWinner.mockReturnValue(null);
  useTranscriptStore.setState({
    transcripts: [covered, live],
    currentTranscript: covered,
    isLoaded: false,
  });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual(['take-43']);
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
});

it('holds tracked failed History when the native authority cannot be read', async () => {
  const pending: Transcript = {
    ...row,
    takeTracked: true,
    status: 'failed',
    text: '',
    audioUrl: 'file:///audio/pending.m4a',
  };
  await StorageService.saveTranscripts([pending]);
  mockListLive.mockImplementationOnce(() => {
    throw new Error('Authority unavailable');
  });
  useTranscriptStore.setState({
    transcripts: [pending],
    currentTranscript: pending,
    isLoaded: false,
  });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().isLoaded).toBe(false);
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
  expect(await StorageService.getTranscripts()).toEqual([pending]);
});

it('hides a fenced winner and its leftover recovery while keeping live and legacy History', async () => {
  const covered = { ...row, takeWinnerVersion: 'winner-42', jobId: 'take-42' };
  const live = { ...row, id: 'take-43', text: 'Live take.', takeWinnerVersion: 'winner-43' };
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([covered, live, legacy]);
  mockListLive.mockReturnValue(['take-43']);
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    { jobId: 'take-42', route: { provider: 'cloud' }, result: { text: 'Old recovered text.' } },
    { jobId: 'take-42-retry-123', route: { provider: 'cloud' }, result: { text: 'Old retry.' } },
  ]);
  useTranscriptStore.setState({
    transcripts: [covered, live, legacy],
    currentTranscript: covered,
    isLoaded: false,
  });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
  expect(useTranscriptStore.getState().transcripts.map(({ id, text }) => ({ id, text }))).toEqual([
    { id: 'take-43', text: 'Live take.' },
    { id: 'take-44', text: 'Older take.' },
  ]);
});

it('leaves live takes and their retries to the native settlement authority', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListLive.mockReturnValue(['take-42']);
  mockReadWinner.mockReturnValue(null);
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    { jobId: 'take-42', route: { provider: 'cloud' }, result: { text: 'Provisional original.' } },
    {
      jobId: 'take-42-retry-123',
      route: { provider: 'cloud' },
      result: { text: 'Provisional retry.' },
    },
    { jobId: 'take-45', route: { provider: 'cloud' }, result: { text: 'Legacy result.' } },
  ]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual([
    'take-44',
    'take-45',
  ]);
  expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([
    'take-44',
    'take-45',
  ]);
  expect(garbageCollectTranscriptAudio).not.toHaveBeenCalled();
});

it('recovers an unacknowledged native winner through the History store after launch', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListLive.mockReturnValue(['take-42']);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([
    'take-42',
    'take-44',
  ]);
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual([
    'take-42',
    'take-44',
  ]);
  expect(mockAcknowledgeHistory).toHaveBeenCalledWith('take-42', 'winner-42');
});

it('keeps a refused native winner for the next History load without collecting its audio', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListLive.mockReturnValue(['take-42']);
  const save = jest
    .spyOn(StorageService, 'saveTranscripts')
    .mockRejectedValueOnce(new Error('disk full'));
  try {
    useTranscriptStore.setState({ transcripts: [], isLoaded: false });
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual(['take-44']);
    expect(mockAcknowledgeHistory).not.toHaveBeenCalled();
    expect(garbageCollectTranscriptAudio).not.toHaveBeenCalled();
    useTranscriptStore.setState({ isLoaded: false });
    await useTranscriptStore.getState().loadTranscripts();
    expect((await StorageService.getTranscripts()).map(({ id }) => id)).toEqual([
      'take-42',
      'take-44',
    ]);
    expect(mockAcknowledgeHistory).toHaveBeenCalledWith('take-42', 'winner-42');
  } finally {
    save.mockRestore();
  }
});

it('does not recover a fenced take whose History row was already erased', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListBlocked.mockReturnValue(['take-42']);
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    { jobId: 'take-42', route: { provider: 'cloud' }, result: { text: 'Old recovered text.' } },
    { jobId: 'take-42-retry-123', route: { provider: 'cloud' }, result: { text: 'Old retry.' } },
  ]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual(['take-44']);
  expect(mockListBlocked).toHaveBeenCalledTimes(1);
});

it('does not recover old uploads while the blocked-take list is unreadable', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListBlocked.mockImplementationOnce(() => {
    throw new Error('Authority unavailable');
  });
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    { jobId: 'take-42', route: { provider: 'cloud' }, result: { text: 'Old recovered text.' } },
  ]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().isLoaded).toBe(false);
  expect(useTranscriptStore.getState().error).toBe('Authority unavailable');
  expect(await StorageService.getTranscripts()).toEqual([legacy]);
});

it('keeps provider recovery available on Android without the iOS authority', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockListBlocked.mockImplementationOnce(() => {
    throw new Error('iOS authority unavailable');
  });
  mockListPendingProviderRecoveryJobs.mockReturnValue([
    { jobId: 'take-42', route: { provider: 'cloud' }, result: { text: 'Recovered text.' } },
  ]);
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  try {
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().transcripts.map(({ id }) => id)).toEqual(['take-42']);
    expect(mockListBlocked).not.toHaveBeenCalled();
  } finally {
    if (descriptor) Object.defineProperty(Platform, 'OS', descriptor);
  }
});

it('keeps legacy History untouched when the native fence is unavailable', async () => {
  const legacy = { ...row, id: 'take-44', text: 'Older take.' };
  await StorageService.saveTranscripts([legacy]);
  mockListBlocked.mockImplementationOnce(() => {
    throw new Error('Authority unavailable');
  });
  useTranscriptStore.setState({ transcripts: [], isLoaded: false });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(await StorageService.getTranscripts()).toEqual([legacy]);
  expect(useTranscriptStore.getState().isLoaded).toBe(false);
  expect(garbageCollectTranscriptAudio).not.toHaveBeenCalled();
});

it('keeps stored History untouched when the native fence cannot be read', async () => {
  const guarded = { ...row, takeWinnerVersion: 'winner-42' };
  await StorageService.saveTranscripts([guarded]);
  mockListLive.mockImplementationOnce(() => {
    throw new Error('Authority unavailable');
  });
  useTranscriptStore.setState({
    transcripts: [guarded],
    currentTranscript: guarded,
    isLoaded: false,
  });
  await useTranscriptStore.getState().loadTranscripts();
  expect(useTranscriptStore.getState().transcripts).toEqual([]);
  expect(useTranscriptStore.getState().currentTranscript).toBeNull();
  expect(useTranscriptStore.getState().isLoaded).toBe(false);
  expect(useTranscriptStore.getState().error).toBe('Authority unavailable');
  expect(await StorageService.getTranscripts()).toEqual([guarded]);
});

it('retains other History updates while a winner readback is pending', async () => {
  const other: Transcript = { ...row, id: 'take-43', text: 'Other take.' };
  await StorageService.saveTranscripts([other]);
  useTranscriptStore.setState({ transcripts: [other] });
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realRead = StorageService.getTranscripts.bind(StorageService);
  const read = jest.spyOn(StorageService, 'getTranscripts').mockImplementationOnce(async () => {
    started();
    await held;
    return realRead();
  });
  try {
    const saving = useTranscriptStore.getState().saveTakeWinner('take-42');
    await entered;
    const updating = useTranscriptStore
      .getState()
      .updateTranscript('take-43', { text: 'Edited other take.' });
    release();
    await Promise.all([saving, updating]);
    expect((await StorageService.getTranscripts()).map(({ id, text }) => ({ id, text }))).toEqual([
      { id: 'take-42', text: 'We met Monday.' },
      { id: 'take-43', text: 'Edited other take.' },
    ]);
  } finally {
    release();
    read.mockRestore();
  }
});
