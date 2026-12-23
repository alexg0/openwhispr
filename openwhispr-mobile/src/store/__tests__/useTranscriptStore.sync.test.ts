jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(),
    removeItem: jest.fn(),
    takeAuthority: {
      clear: jest.fn(),
      cancel: jest.fn(),
      dropLegacy: jest.fn(),
      erasePendingAudio: jest.fn(async () => []),
      listLive: jest.fn((): string[] => []),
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
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    getTranscripts: jest.fn(async () => mockPersistedTranscripts),
    saveTranscripts: jest.fn(async (rows: unknown[]) => {
      mockPersistedTranscripts = rows;
    }),
    clearTranscripts: jest.fn(async () => {
      mockPersistedTranscripts = [];
    }),
    // An index that was never written reads as empty, as the real storage returns it.
    loadKeptTakeAudio: jest.fn((): unknown[] => []),
    saveKeptTakeAudio: jest.fn(),
  },
}));

import {
  getPendingTranscriptReconcile,
  registerPendingTranscriptReconcile,
  useTranscriptStore,
} from '../useTranscriptStore';
import type { RemoteTranscription } from '@/data/remote/transcriptionsApi';

function remoteRow(overrides: Partial<RemoteTranscription> = {}): RemoteTranscription {
  return {
    id: 'cloud-1',
    client_transcription_id: 'client-1',
    text: 'Dictated on Mac',
    raw_text: 'dictated on mac',
    word_count: 3,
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

describe('useTranscriptStore sync actions', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    const { AppGroupStorage: native } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    native.takeAuthority.cancel.mockReset();
    native.takeAuthority.listLive.mockReset().mockReturnValue([]);
    mockErasePending.mockReset();
    useTranscriptStore.setState({ isLoaded: true, isLoading: false });
    await useTranscriptStore.getState().loadTranscripts();
    useTranscriptStore.setState({ erasureNotice: null });
    jest.clearAllMocks();
    mockPersistedTranscripts = [];
    mockPendingDeletes = [];
    useTranscriptStore.setState({
      transcripts: [],
      currentTranscript: null,
      isLoading: false,
      isLoaded: true,
      error: null,
    });
  });

  it('inserts remote transcripts, ignores usage-only rows with empty text, and deduplicates by client ID', async () => {
    await useTranscriptStore.getState().addTranscript({
      id: 'client-local',
      text: 'Dictated on iPhone',
      provider: 'cloud',
      jobId: 'client-local',
    });

    await useTranscriptStore.getState().applySyncedTranscriptions([
      remoteRow({ id: 'cloud-usage-only', client_transcription_id: 'u-1', text: '   ' }),
      remoteRow({
        id: 'cloud-local-match',
        client_transcription_id: 'client-local',
        text: 'Dictated on iPhone',
      }),
      remoteRow({
        id: 'cloud-mac-1',
        client_transcription_id: 'mac-1',
        text: 'Dictated on Mac',
        provider: 'groq',
      }),
    ]);

    const rows = useTranscriptStore.getState().transcripts;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === 'client-local')?.cloudId).toBe('cloud-local-match');
    expect(rows.find((r) => r.id === 'mac-1')).toMatchObject({
      cloudId: 'cloud-mac-1',
      text: 'Dictated on Mac',
      originalText: 'dictated on mac',
      spokenDurationMs: 2500,
      provider: 'cloud',
      status: 'completed',
    });
  });

  it('removes local rows when a remote tombstone arrives', async () => {
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-1', client_transcription_id: 'mac-1', text: 'Hello' }),
      ]);
    expect(useTranscriptStore.getState().transcripts).toHaveLength(1);

    await useTranscriptStore.getState().applySyncedTranscriptions([
      remoteRow({
        id: 'cloud-1',
        client_transcription_id: 'mac-1',
        text: '',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
    ]);

    expect(useTranscriptStore.getState().transcripts).toHaveLength(0);
  });

  // A take the owner still holds live and refuses to cancel keeps its History row, for a tombstone
  // and for a delete. The tombstone pass reports it so the pull keeps its cursor, and the next
  // pass removes the row once the owner accepts.
  it('keeps the row and shows the notice while the take owner refuses the removal', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-9', client_transcription_id: 'take-9', text: 'Hello' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    group.takeAuthority.cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    group.takeAuthority.listLive.mockReturnValue(['take-9']);
    const tombstone = remoteRow({
      id: 'cloud-9',
      client_transcription_id: 'take-9',
      text: '',
      deleted_at: '2026-12-06T00:00:00.000Z',
    });

    expect(await useTranscriptStore.getState().applySyncedTranscriptions([tombstone])).toBe(false);
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toContain('take-9');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/recording/i);

    // An empty verified sweep cannot see the live take, so the notice stays until the replay.
    const heldRows = useTranscriptStore.getState().transcripts;
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/recording/i);
    useTranscriptStore.setState({ transcripts: heldRows });

    await useTranscriptStore.getState().deleteTranscript('take-9');
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toContain('take-9');
    expect(useTranscriptStore.getState().error).toMatch(/could not be removed/i);

    group.takeAuthority.cancel.mockReset();
    expect(await useTranscriptStore.getState().applySyncedTranscriptions([tombstone])).toBe(true);
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).not.toContain('take-9');
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
    mockErasePending.mockReset();
  });

  it('takes the notice down once a refused recording is deleted successfully', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-8', client_transcription_id: 'take-8', text: 'Hello' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    group.takeAuthority.cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    group.takeAuthority.listLive.mockReturnValue(['take-8']);

    await useTranscriptStore.getState().deleteTranscript('take-8');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/recording/i);

    group.takeAuthority.cancel.mockReset();
    await useTranscriptStore.getState().deleteTranscript('take-8');
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).not.toContain('take-8');
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
    mockErasePending.mockReset();
  });

  it("keeps another recording's kept-copy warning when a refused Delete of a different recording succeeds", async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    const kept = require('@/lib/keptTakeAudio') as { eraseKeptTakeAudio: () => Promise<boolean> };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-a', client_transcription_id: 'take-a', text: 'Alpha' }),
        remoteRow({ id: 'cloud-b', client_transcription_id: 'take-b', text: 'Bravo' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    group.takeAuthority.cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    group.takeAuthority.listLive.mockReturnValue(['take-a', 'take-b']);
    await useTranscriptStore.getState().deleteTranscript('take-a');
    await useTranscriptStore.getState().deleteTranscript('take-b');

    // B is removed, but its kept copy could not be erased: its own warning shows.
    group.takeAuthority.cancel.mockReset();
    const erase = jest.spyOn(kept, 'eraseKeptTakeAudio').mockResolvedValueOnce(false);
    await useTranscriptStore.getState().deleteTranscript('take-b');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/kept recording/i);

    // A's retry erases only A's kept copy; B's warning must stay.
    erase.mockResolvedValueOnce(true);
    await useTranscriptStore.getState().deleteTranscript('take-a');
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toEqual([]);
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/kept recording/i);
    erase.mockRestore();
    mockErasePending.mockReset();
  });

  it("keeps a kept-copy warning that came first through another recording's refused Delete and later success", async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    const kept = require('@/lib/keptTakeAudio') as { eraseKeptTakeAudio: () => Promise<boolean> };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-a', client_transcription_id: 'take-a', text: 'Alpha' }),
        remoteRow({ id: 'cloud-b', client_transcription_id: 'take-b', text: 'Bravo' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    group.takeAuthority.cancel.mockReset();
    const erase = jest.spyOn(kept, 'eraseKeptTakeAudio').mockResolvedValueOnce(false);
    await useTranscriptStore.getState().deleteTranscript('take-b');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/kept recording/i);

    // A's Delete is then refused by its owner: B's warning is not replaced.
    group.takeAuthority.cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    group.takeAuthority.listLive.mockReturnValue(['take-a']);
    await useTranscriptStore.getState().deleteTranscript('take-a');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/kept recording/i);

    // A's Delete succeeds but its recordings are not confirmed erased yet: still B's warning.
    group.takeAuthority.cancel.mockReset();
    erase.mockResolvedValueOnce(true);
    mockErasePending.mockResolvedValueOnce(['take-a']);
    await useTranscriptStore.getState().deleteTranscript('take-a');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/kept recording/i);
    erase.mockRestore();
    mockErasePending.mockReset();
  });

  it.each(['clearTranscripts', 'resetForAccountSwitch'] as const)(
    'leaves no refused removal behind after %s, so an empty History shows no notice',
    async (reset) => {
      if (Platform.OS !== 'ios') return;
      const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
      };
      mockErasePending.mockResolvedValue([]);
      await useTranscriptStore
        .getState()
        .applySyncedTranscriptions([
          remoteRow({ id: 'cloud-7', client_transcription_id: 'take-7', text: 'Hello' }),
        ]);
      useTranscriptStore.setState({
        transcripts: useTranscriptStore
          .getState()
          .transcripts.map((row) => ({ ...row, takeTracked: true })),
      });
      group.takeAuthority.cancel.mockImplementation(() => {
        throw new Error('native cancel refused');
      });
      group.takeAuthority.listLive.mockReturnValue(['take-7']);
      await useTranscriptStore.getState().deleteTranscript('take-7');
      expect(useTranscriptStore.getState().erasureNotice).toMatch(/recording/i);

      group.takeAuthority.cancel.mockReset();
      await useTranscriptStore.getState()[reset]();
      // The Home view is already loaded, so the warning must go with the reset, not at the next load.
      expect(useTranscriptStore.getState().erasureNotice).toBeNull();
      await useTranscriptStore.getState().loadTranscripts();
      expect(useTranscriptStore.getState().transcripts).toEqual([]);
      expect(useTranscriptStore.getState().erasureNotice).toBeNull();
      mockErasePending.mockReset();
    },
  );

  it('keeps the refusal when History cannot store the removal, and ends it once it can', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock; listLive: jest.Mock } };
    };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-8', client_transcription_id: 'take-8', text: 'Hello' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, takeTracked: true })),
    });
    group.takeAuthority.cancel.mockImplementation(() => {
      throw new Error('native cancel refused');
    });
    group.takeAuthority.listLive.mockReturnValue(['take-8']);
    await useTranscriptStore.getState().deleteTranscript('take-8');
    group.takeAuthority.cancel.mockReset();

    const { StorageService } = require('@/services/storage/StorageService') as {
      StorageService: { saveTranscripts: jest.Mock };
    };
    StorageService.saveTranscripts.mockRejectedValueOnce(new Error('disk full'));
    await useTranscriptStore.getState().deleteTranscript('take-8');
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toContain('take-8');
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/recording/i);

    await useTranscriptStore.getState().deleteTranscript('take-8');
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
    mockErasePending.mockReset();
  });

  // A legacy row has no take of its own, so removal drops its row id and job id at the owner,
  // which legacy admission and recovery read.
  it('drops a legacy row and its job id at the take owner before the row is removed', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { dropLegacy: jest.Mock } };
    };
    mockErasePending.mockResolvedValue([]);
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-l', client_transcription_id: 'job-l', text: 'Hello' }),
      ]);
    useTranscriptStore.setState({
      transcripts: useTranscriptStore
        .getState()
        .transcripts.map((row) => ({ ...row, id: 'legacy-l', jobId: 'job-l' })),
    });
    group.takeAuthority.dropLegacy.mockImplementationOnce(() => {
      throw new Error('owner unavailable');
    });
    await useTranscriptStore.getState().deleteTranscript('legacy-l');
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).toContain('legacy-l');

    await useTranscriptStore.getState().deleteTranscript('legacy-l');
    expect(group.takeAuthority.dropLegacy).toHaveBeenLastCalledWith(['legacy-l', 'job-l']);
    expect(useTranscriptStore.getState().transcripts.map((row) => row.id)).not.toContain(
      'legacy-l',
    );
    mockErasePending.mockReset();
  });

  // the native take is cancelled before its row leaves History, so a
  // transfer already queued cannot be admitted for a recording the person removed.
  it('cancels the native take before the row is removed, for a delete and for a tombstone', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock } };
    };
    const { StorageService } = require('@/services/storage/StorageService') as {
      StorageService: { saveTranscripts: jest.Mock };
    };
    mockErasePending.mockResolvedValue([]);
    const seed = async (cloud: string, take: string) => {
      await useTranscriptStore
        .getState()
        .applySyncedTranscriptions([
          remoteRow({ id: cloud, client_transcription_id: take, text: 'Hello' }),
        ]);
      useTranscriptStore.setState({
        transcripts: useTranscriptStore
          .getState()
          .transcripts.map((row) => ({ ...row, takeTracked: true })),
      });
      group.takeAuthority.cancel.mockClear();
      StorageService.saveTranscripts.mockClear();
    };
    const savedWithout = (take: string) =>
      StorageService.saveTranscripts.mock.calls.findIndex(
        (call: unknown[][]) => !(call[0] as Array<{ id: string }>).some((row) => row.id === take),
      );

    await seed('cloud-d1', 'take-d1');
    await useTranscriptStore.getState().deleteTranscript('take-d1');
    const cancelOrder = group.takeAuthority.cancel.mock.invocationCallOrder[0];
    expect(group.takeAuthority.cancel).toHaveBeenCalledWith('take-d1');
    const removalIndex = savedWithout('take-d1');
    expect(removalIndex).toBeGreaterThanOrEqual(0);
    expect(cancelOrder).toBeLessThan(
      StorageService.saveTranscripts.mock.invocationCallOrder[removalIndex],
    );

    await seed('cloud-d2', 'take-d2');
    await useTranscriptStore.getState().applySyncedTranscriptions([
      remoteRow({
        id: 'cloud-d2',
        client_transcription_id: 'take-d2',
        text: '',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
    ]);
    const tombstoneCancel = group.takeAuthority.cancel.mock.invocationCallOrder[0];
    const tombstoneSave = savedWithout('take-d2');
    expect(tombstoneSave).toBeGreaterThanOrEqual(0);
    expect(tombstoneCancel).toBeLessThan(
      StorageService.saveTranscripts.mock.invocationCallOrder[tombstoneSave],
    );
    mockErasePending.mockReset();
  });

  it('cancels the native take of a tombstoned tracked row and raises no notice when it is erased', async () => {
    if (Platform.OS !== 'ios') return;
    const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
      AppGroupStorage: { takeAuthority: { cancel: jest.Mock } };
    };
    mockErasePending.mockResolvedValueOnce([]);
    useTranscriptStore.setState({ erasureNotice: null });
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-8', client_transcription_id: 'take-8', text: 'Hello' }),
      ]);
    await useTranscriptStore.getState().applySyncedTranscriptions([
      remoteRow({
        id: 'cloud-8',
        client_transcription_id: 'take-8',
        text: '',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
    ]);

    expect(group.takeAuthority.cancel).toHaveBeenCalledWith('take-8');
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
  });

  it('queues cloud delete and triggers sync when deleting a synced transcript', async () => {
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-9', client_transcription_id: 'mac-9', text: 'Delete me' }),
      ]);
    jest.clearAllMocks();

    await useTranscriptStore.getState().deleteTranscript('mac-9');

    expect(mockQueueTranscriptionDelete).toHaveBeenCalledWith('cloud-9');
    expect(mockRequestSync).toHaveBeenCalledWith('after-write');
  });

  // an Offline take reaches neither Backup nor analytics, and the same
  // store does both for a take that is not local-only, so the observers can fail.
  it('sends a localOnly transcript to neither Backup nor analytics, and an ordinary one to both', async () => {
    const { logTranscriptionCompleted } = require('@/lib/appsflyer') as {
      logTranscriptionCompleted: jest.Mock;
    };
    await useTranscriptStore.getState().addTranscript({
      id: 'local-only-1',
      text: 'Stay on device',
      provider: 'local',
      localOnly: true,
    });

    expect(mockRequestSync).not.toHaveBeenCalled();
    expect(logTranscriptionCompleted).not.toHaveBeenCalled();

    await useTranscriptStore.getState().addTranscript({
      id: 'cloud-take-1',
      text: 'Goes to Backup',
      provider: 'cloud',
    });
    expect(mockRequestSync).toHaveBeenCalledWith('after-write');
    expect(logTranscriptionCompleted).toHaveBeenCalledTimes(1);
  });

  it('drops cloud IDs on anonymous account link and wipes on account switch without queueing deletes', async () => {
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-1', client_transcription_id: 'anon-1', text: 'Keep me' }),
      ]);
    await useTranscriptStore.getState().dropCloudIdsForAccountLink();
    expect(useTranscriptStore.getState().transcripts[0]?.cloudId).toBeUndefined();
    expect(useTranscriptStore.getState().transcripts[0]?.text).toBe('Keep me');

    await useTranscriptStore.getState().resetForAccountSwitch();
    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockQueueTranscriptionDelete).not.toHaveBeenCalled();
    const { AppGroupStorage, APP_GROUP_KEYS } =
      require('../../../modules/app-group-storage/src') as {
        AppGroupStorage: { removeItem: jest.Mock };
        APP_GROUP_KEYS: Record<string, string>;
      };
    if (Platform.OS === 'ios') {
      // The previous account's rows are fenced as History held them, then native code erases what
      // the fence covered; the store never drops the orphaned raw transcript itself.
      const { AppGroupStorage: group } = require('../../../modules/app-group-storage/src') as {
        AppGroupStorage: {
          takeAuthority: { clear: jest.Mock; erasePendingAudio: jest.Mock };
        };
      };
      expect(group.takeAuthority.clear).toHaveBeenCalledTimes(1);
      expect(JSON.parse(group.takeAuthority.clear.mock.calls[0][0] as string)).toEqual([
        expect.objectContaining({ text: 'Keep me' }),
      ]);
      expect(group.takeAuthority.erasePendingAudio).toHaveBeenCalledTimes(1);
      expect(AppGroupStorage.removeItem).not.toHaveBeenCalledWith(
        APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT,
      );
    } else {
      expect(AppGroupStorage.removeItem).toHaveBeenCalledWith(
        APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT,
      );
    }
  });

  it('skips pending cloud deletes during pull, preserves desktop metadata, and discards stale epoch pages', async () => {
    mockPendingDeletes = [{ cloudId: 'cloud-pending-delete', attempts: 0 }];
    const epochBeforeClear = useTranscriptStore.getState().getHistoryEpoch();

    await useTranscriptStore.getState().applySyncedTranscriptions(
      [
        remoteRow({
          id: 'cloud-pending-delete',
          client_transcription_id: 'del-1',
          text: 'Should not resurrect',
        }),
        remoteRow({
          id: 'cloud-local-file',
          client_transcription_id: 'desk-1',
          text: 'Uploaded file from desktop',
          provider: 'local-whisper',
          source: 'file',
        }),
      ],
      epochBeforeClear,
    );

    const rows = useTranscriptStore.getState().transcripts;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      cloudId: 'cloud-local-file',
      provider: 'local',
      requestContext: 'file',
    });

    await useTranscriptStore.getState().clearTranscripts();
    expect(mockQueueTranscriptionDelete).toHaveBeenCalledWith('cloud-local-file');

    // A stale pull page started before clearTranscripts must be discarded.
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions(
        [remoteRow({ id: 'cloud-stale', client_transcription_id: 'stale-1', text: 'Stale' })],
        epochBeforeClear,
      );
    expect(useTranscriptStore.getState().transcripts).toHaveLength(0);
  });

  it('queues cloud delete when a transcript is deleted while its batch-create is in flight', async () => {
    const epoch = useTranscriptStore.getState().getAccountSwitchEpoch();
    await useTranscriptStore.getState().markTranscriptionsSynced(
      [
        {
          localId: 'deleted-mid-flight',
          cloudId: 'cloud-orphan-1',
          clientTranscriptionId: 'cid-orphan',
          syncedAt: Date.now(),
        },
      ],
      epoch,
    );

    expect(mockQueueTranscriptionDelete).toHaveBeenCalledWith('cloud-orphan-1');
    expect(mockRequestSync).toHaveBeenCalledWith('after-write');
  });

  it("tells the person when the previous account's kept audio could not be erased on a switch", async () => {
    const kept = require('@/lib/keptTakeAudio') as { eraseKeptTakeAudio: () => Promise<boolean> };
    const erase = jest.spyOn(kept, 'eraseKeptTakeAudio').mockResolvedValueOnce(false);

    await useTranscriptStore.getState().resetForAccountSwitch();

    expect(erase).toHaveBeenCalledTimes(1);
    expect(useTranscriptStore.getState().error).toMatch(/some recovery data could not be erased/);
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/could not be erased yet/);
    await useTranscriptStore.getState().resetForAccountSwitch();
    expect(useTranscriptStore.getState().error).toBeNull();
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
    erase.mockRestore();
  });

  it('ignores stale push acks after resetForAccountSwitch without queueing cloud deletes', async () => {
    await useTranscriptStore.getState().addTranscript({
      id: 'user-a-local',
      text: 'User A dictation',
      provider: 'cloud',
    });
    const epochBeforeSwitch = useTranscriptStore.getState().getAccountSwitchEpoch();

    await useTranscriptStore.getState().resetForAccountSwitch();
    mockQueueTranscriptionDelete.mockClear();
    mockRequestSync.mockClear();

    await useTranscriptStore.getState().markTranscriptionsSynced(
      [
        {
          localId: 'user-a-local',
          cloudId: 'cloud-user-a-1',
          clientTranscriptionId: 'user-a-local',
          syncedAt: Date.now(),
        },
      ],
      epochBeforeSwitch,
    );

    expect(mockQueueTranscriptionDelete).not.toHaveBeenCalled();
    expect(mockRequestSync).not.toHaveBeenCalled();
  });

  it('skips queueing cloud deletes when clearTranscripts is called with deleteFromCloud false', async () => {
    await useTranscriptStore
      .getState()
      .applySyncedTranscriptions([
        remoteRow({ id: 'cloud-keep', client_transcription_id: 'keep-1', text: 'Keep in cloud' }),
      ]);

    await useTranscriptStore.getState().clearTranscripts({ deleteFromCloud: false });

    expect(useTranscriptStore.getState().transcripts).toEqual([]);
    expect(mockQueueTranscriptionDelete).not.toHaveBeenCalled();
    expect(mockRequestSync).not.toHaveBeenCalled();
  });

  it('preserves jobId as clientTranscriptionId when retrying a failed keyboard transcript', async () => {
    const { transcribeAndCleanup } = require('@/lib/transcribeAndCleanup') as {
      transcribeAndCleanup: jest.Mock;
    };
    const { transcriptAudioExists } = require('@/lib/transcriptAudio') as {
      transcriptAudioExists: jest.Mock;
    };
    transcriptAudioExists.mockResolvedValueOnce(true);
    transcribeAndCleanup.mockResolvedValueOnce({
      text: 'Recovered keyboard text',
      originalText: 'recovered keyboard text',
      transcription: {
        duration: 4,
        provider: 'cloud',
        inferenceRoute: { provider: 'cloud', modelId: 'whisper' },
      },
    });

    await useTranscriptStore.getState().addFailedTranscript({
      id: 'kb-failed-1',
      jobId: 'kb-job-uuid-42',
      audioUrl: 'file:///retained/kb.m4a',
      provider: 'cloud',
      errorMessage: 'Network lost',
    });

    const retried = await useTranscriptStore.getState().retryTranscript('kb-failed-1');
    expect(retried.clientTranscriptionId).toBe('kb-job-uuid-42');
    expect(transcribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ clientTranscriptionId: 'kb-job-uuid-42' }),
      expect.anything(),
    );
  });

  it('tracks overlapping and rejecting transcript reconciles until all settle', async () => {
    expect(getPendingTranscriptReconcile()).toBeNull();
    let resolveFirst!: () => void;
    let rejectSecond!: (err: Error) => void;
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<void>((_resolve, reject) => {
      rejectSecond = reject;
    });

    registerPendingTranscriptReconcile(first);
    registerPendingTranscriptReconcile(second);
    const pending = getPendingTranscriptReconcile();
    expect(pending).not.toBeNull();

    // Even if the second promise rejects first, the tracker stays active until the first finishes.
    rejectSecond(new Error('reconcile failed'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(getPendingTranscriptReconcile()).not.toBeNull();

    resolveFirst();
    await expect(pending).resolves.toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(getPendingTranscriptReconcile()).toBeNull();
  });
});
