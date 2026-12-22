let mockLive: string[] = [];
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(),
    removeItem: jest.fn(),
    takeAuthority: {
      clear: jest.fn(),
      cancel: jest.fn(),
      erasePendingAudio: jest.fn(async () => []),
      readWinner: jest.fn(() => null),
      listRecoveryAttempts: jest.fn(() => []),
      listLive: () => mockLive,
      listBlocked: () => [],
    },
  },
  APP_GROUP_KEYS: {
    KEYBOARD_RECORDING_JOB_ID: 'keyboard_recording_job_id',
    KEYBOARD_RECORDING_ACTIVE: 'keyboard_recording_active',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT: 'keyboard_orphaned_raw_transcript',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID: 'keyboard_orphaned_raw_transcript_job_id',
    KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID: 'keyboard_orphaned_transcript_cleaned_job_id',
  },
}));
jest.mock('../../../modules/audio-tools/src', () => ({
  AudioTools: { isAvailable: () => false, cleanup: jest.fn(async () => undefined) },
}));
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  listPendingProviderRecoveryJobs: () => [],
  clearKeyboardProviderRecovery: jest.fn(),
}));
jest.mock('@/lib/keyboardDirectOutbox', () => ({
  clearKeyboardDirectOutbox: jest.fn(async () => undefined),
}));
jest.mock('@/lib/providerJobActivity', () => ({ isProviderJobActive: () => false }));
jest.mock('@/lib/transcribeAndCleanup', () => ({ transcribeAndCleanup: jest.fn() }));
jest.mock('@/lib/transcriptionLanguage', () => ({ getPreferredTranscriptionLanguage: () => 'en' }));
jest.mock('@/lib/transcriptAudio', () => ({
  deleteManagedTranscriptAudio: jest.fn(async () => undefined),
  garbageCollectTranscriptAudio: jest.fn(async () => undefined),
  isManagedTranscriptAudioUri: () => false,
  isWavAudioFile: () => false,
  retainTranscriptAudio: jest.fn(async (uri: string) => uri),
  RETAINED_AUDIO_MAX_AGE_MS: 86_400_000,
  transcriptAudioExists: jest.fn(async () => false),
}));
jest.mock('@/lib/appsflyer', () => ({ logTranscriptionCompleted: jest.fn() }));
jest.mock('@/store/useHandoffStore', () => ({
  useHandoffStore: { getState: () => ({ isActive: false }) },
}));
// Reading History resolves the signed-in account; the real store pulls in an ES-module auth client.
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ isInitialized: true, user: null, sessionCookie: null }) },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));

import { Platform } from 'react-native';
// Real erasure by default; a test overrides one call to say what native code confirmed.
const mockErasePending = jest.fn();
jest.mock('@/lib/erasePendingVerifiedAudio', () => ({
  erasePendingVerifiedAudio: (...args: unknown[]) => {
    const actual = jest.requireActual('@/lib/erasePendingVerifiedAudio');
    return mockErasePending(...args) ?? actual.erasePendingVerifiedAudio();
  },
}));

const mockRequestSync = jest.fn();
jest.mock('@/sync/syncEngine', () => ({
  requestSync: (...args: unknown[]) => mockRequestSync(...args),
}));
const mockQueueTranscriptionDelete = jest.fn();
const mockQueueTranscriptionDeletes = jest.fn((cloudIds: string[]) => {
  for (const id of cloudIds) mockQueueTranscriptionDelete(id);
});
let mockPendingDeletes: Array<{ cloudId: string; attempts: number }> = [];
jest.mock('@/sync/transcriptionDeleteQueue', () => ({
  queueTranscriptionDelete: (...args: unknown[]) => mockQueueTranscriptionDelete(...args),
  queueTranscriptionDeletes: (cloudIds: string[]) => mockQueueTranscriptionDeletes(cloudIds),
  getPendingTranscriptionDeletes: () => mockPendingDeletes,
}));

let mockPersistedTranscripts: unknown[] = [];
// The saved pending-removal list outlives a module reload, as the app's storage outlives a restart.
let mockPendingRemovals: string[] = [];
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    getTranscripts: jest.fn(async () => mockPersistedTranscripts),
    saveTranscripts: jest.fn(async (rows: unknown[]) => {
      mockPersistedTranscripts = rows;
    }),
    clearTranscripts: jest.fn(async () => {
      mockPersistedTranscripts = [];
    }),
    loadKeptTakeAudio: jest.fn((): unknown[] => []),
    saveKeptTakeAudio: jest.fn(),
    loadPendingTakeRemovals: jest.fn(() => [...mockPendingRemovals]),
    savePendingTakeRemovals: jest.fn((ids: string[]) => {
      mockPendingRemovals = [...ids];
    }),
  },
}));

import type { RemoteTranscription } from '@/data/remote/transcriptionsApi';

function remoteRow(overrides: Partial<RemoteTranscription> = {}): RemoteTranscription {
  return {
    id: 'cloud-r',
    client_transcription_id: 'take-r',
    text: 'Hello',
    raw_text: 'hello',
    word_count: 1,
    source: 'desktop',
    provider: 'cloud',
    model: null,
    language: 'en',
    audio_duration_ms: 2500,
    status: 'completed',
    deleted_at: null,
    created_at: '2026-12-05T14:00:00.000Z',
    updated_at: '2026-12-05T14:00:01.000Z',
    ...overrides,
  };
}

// Intent (OPEN-72 finding 2): a removal whose native cancel was refused survives a restart, so
// recovery of the still-live take cannot bring the deleted recording back and the next erase pass
// retries the cancel until it lands.
describe('removal that survives a restart', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPersistedTranscripts = [];
    mockPendingRemovals = [];
    mockLive = [];
    jest.resetModules();
  });

  function freshStore() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('../useTranscriptStore') as typeof import('../useTranscriptStore'))
      .useTranscriptStore;
  }

  it('keeps a refused-cancel take out of History and retries the cancel after a restart', async () => {
    if (Platform.OS !== 'ios') return;
    const native = () =>
      (
        require('../../../modules/app-group-storage/src') as {
          AppGroupStorage: { takeAuthority: { cancel: jest.Mock } };
        }
      ).AppGroupStorage.takeAuthority;
    const before = freshStore();
    before.setState({ isLoaded: true });
    await before.getState().applySyncedTranscriptions([remoteRow()]);
    before.setState({
      transcripts: before.getState().transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    native().cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    mockErasePending.mockResolvedValue([]);
    await before
      .getState()
      .applySyncedTranscriptions([remoteRow({ text: '', deleted_at: '2026-12-06T00:00:00.000Z' })]);
    expect(mockPendingRemovals).toEqual(['take-r']);

    // Restart: a new module instance reads the saved list while the take is still live natively.
    jest.resetModules();
    mockLive = ['take-r'];
    const after = freshStore();
    native().cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    await after.getState().loadTranscripts();
    expect(after.getState().transcripts.map((row) => row.id)).not.toContain('take-r');
    expect(after.getState().erasureNotice).toMatch(/recording/i);
    expect(native().cancel).toHaveBeenCalledWith('take-r');

    // The cancel finally lands: the saved removal clears and the notice goes.
    native().cancel.mockReset();
    await after.getState().loadTranscripts();
    expect(mockPendingRemovals).toEqual([]);
    expect(after.getState().erasureNotice).toBeNull();
    mockErasePending.mockReset();
  });
});
