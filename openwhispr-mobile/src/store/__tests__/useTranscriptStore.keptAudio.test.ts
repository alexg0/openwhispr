jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ isInitialized: true, user: null }) },
}));
jest.mock('@/lib/eraseVerifiedDirectOutbox', () => ({
  eraseVerifiedDirectOutbox: jest.fn(async () => undefined),
  eraseVerifiedDirectOutboxJob: jest.fn(async () => undefined),
}));
jest.mock('expo-file-system/legacy', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const url = require('url') as typeof import('url');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhispr-kept-store-'));
  return {
    cacheDirectory: url.pathToFileURL(`${root}/`).href,
    documentDirectory: url.pathToFileURL(`${root}/`).href,
    makeDirectoryAsync: jest.fn(async (uri: string) => {
      await fs.promises.mkdir(url.fileURLToPath(uri), { recursive: true });
    }),
    copyAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
      await fs.promises.copyFile(url.fileURLToPath(from), url.fileURLToPath(to));
    }),
    deleteAsync: jest.fn(async (uri: string) => {
      await fs.promises.rm(url.fileURLToPath(uri), { force: true });
    }),
    getInfoAsync: jest.fn(async (uri: string) => ({
      exists: fs.existsSync(url.fileURLToPath(uri)),
    })),
    readDirectoryAsync: jest.fn(async (uri: string) => fs.readdirSync(url.fileURLToPath(uri))),
  };
});
const mockKeptStore: { entries: unknown } = { entries: [] };
const mockTake: { context: string | null; audio: string | null } = { context: null, audio: null };
const mockRelease = jest.fn(async () => undefined);
jest.mock('@/lib/releaseWinnerAudio', () => ({
  releaseWinnerAudio: (...args: unknown[]) => mockRelease(...(args as [])),
}));
jest.mock('@/lib/historyWinner', () => ({
  saveHistoryWinner: jest.fn(async (_authority: unknown, id: string) => [
    { id, text: 'Hello', provider: 'cloud', createdAt: 1, updatedAt: 1 },
  ]),
}));

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(),
    removeItem: jest.fn(),
    takeAuthority: {
      clear: jest.fn(),
      readWinner: () => ({ historyAcknowledged: true, silent: false, version: 'v1' }),
      readContext: () => mockTake.context,
      readAudio: () => mockTake.audio,
      isLegacyUnattributed: () => false,
      cancel: jest.fn(),
      dropLegacy: jest.fn(),
      erasePendingAudio: jest.fn(async () => []),
      listLive: () => [],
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
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  ...jest.requireActual('@/lib/keyboardInferenceRoute'),
  listPendingProviderRecoveryJobs: () => [],
  clearKeyboardProviderRecovery: jest.fn(),
}));
jest.mock('@/lib/keyboardDirectOutbox', () => ({
  clearKeyboardDirectOutbox: jest.fn(async () => undefined),
}));
jest.mock('@/lib/providerJobActivity', () => ({ isProviderJobActive: () => false }));
jest.mock('@/lib/transcribeAndCleanup', () => ({ transcribeAndCleanup: jest.fn() }));
jest.mock('@/lib/transcriptionLanguage', () => ({ getPreferredTranscriptionLanguage: () => 'en' }));
jest.mock('@/lib/appsflyer', () => ({ logTranscriptionCompleted: jest.fn() }));
jest.mock('@/store/useHandoffStore', () => ({
  useHandoffStore: { getState: () => ({ isActive: false }) },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));

import { Platform } from 'react-native';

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
    loadKeptTakeAudio: () => mockKeptStore.entries,
    saveKeptTakeAudio: (entries: unknown[]) => {
      mockKeptStore.entries = entries;
    },
    getTranscripts: jest.fn(async () => mockPersistedTranscripts),
    saveTranscripts: jest.fn(async (rows: unknown[]) => {
      mockPersistedTranscripts = rows;
    }),
    clearTranscripts: jest.fn(async () => {
      mockPersistedTranscripts = [];
    }),
  },
}));

import * as FileSystem from 'expo-file-system/legacy';
import { existsSync, rmSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { keepTakeAudio, listKeptTakeAudio } from '@/lib/keptTakeAudio';
import { eraseKeptTakeAudio } from '@/lib/keptTakeAudio';
import { encodeNativeAppContext } from '@/lib/nativeKeyboardContext';
import { useTranscriptStore } from '../useTranscriptStore';

async function keep(id: string): Promise<string> {
  writeFileSync(fileURLToPath(`${FileSystem.cacheDirectory}${id}.m4a`), `audio ${id}`);
  await keepTakeAudio({ id, sourceUri: `${FileSystem.cacheDirectory}${id}.m4a` });
  return listKeptTakeAudio().find((entry) => entry.id === id)!.uri!;
}

afterAll(() => rmSync(fileURLToPath(FileSystem.cacheDirectory!), { recursive: true, force: true }));

describe('kept dictation audio in History', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockKeptStore.entries = [];
    mockPersistedTranscripts = [];
    useTranscriptStore.setState({
      transcripts: [],
      currentTranscript: null,
      isLoading: false,
      isLoaded: true,
      error: null,
    });
  });

  it('Clear deletes every kept recording', async () => {
    const first = await keep('1766300000000-aa');
    const second = await keep('1766300001000-bb');
    await useTranscriptStore.getState().clearTranscripts();
    expect(existsSync(fileURLToPath(first))).toBe(false);
    expect(existsSync(fileURLToPath(second))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  it('deleting one row deletes only its own kept recording', async () => {
    await useTranscriptStore
      .getState()
      .addTranscript({ id: '1766300000000-aa', text: 'First', provider: 'cloud', jobId: 'aa' });
    const first = await keep('1766300000000-aa');
    const second = await keep('1766300001000-bb');
    await useTranscriptStore.getState().deleteTranscript('1766300000000-aa');
    expect(existsSync(fileURLToPath(first))).toBe(false);
    expect(existsSync(fileURLToPath(second))).toBe(true);
  });

  it('deleting a row whose kept recording cannot be erased says so and keeps the entry for the next start', async () => {
    await useTranscriptStore
      .getState()
      .addTranscript({ id: '1766300000000-cc', text: 'First', provider: 'cloud', jobId: 'cc' });
    await keep('1766300000000-cc');
    const real = jest.mocked(FileSystem.deleteAsync).getMockImplementation()!;
    jest.mocked(FileSystem.deleteAsync).mockImplementation(async (uri, options) => {
      if (uri.includes('kept-')) throw new Error('busy');
      return real(uri, options);
    });
    try {
      await useTranscriptStore.getState().deleteTranscript('1766300000000-cc');
    } finally {
      jest.mocked(FileSystem.deleteAsync).mockImplementation(real);
    }
    expect(useTranscriptStore.getState().erasureNotice).toMatch(/could not be erased yet/);
    expect(useTranscriptStore.getState().error).toMatch(/could not be erased yet/);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['1766300000000-cc']);
    await eraseKeptTakeAudio();
  });

  it('loading History keeps the notice while an expired kept recording stays, and clears it once erased', async () => {
    writeFileSync(fileURLToPath(`${FileSystem.cacheDirectory}stuck.m4a`), 'old audio');
    await keepTakeAudio({
      id: '1766300000000-stuck',
      sourceUri: `${FileSystem.cacheDirectory}stuck.m4a`,
      now: Date.now() - 8 * 24 * 60 * 60 * 1000,
    });
    const real = jest.mocked(FileSystem.deleteAsync).getMockImplementation()!;
    jest.mocked(FileSystem.deleteAsync).mockImplementation(async (uri, options) => {
      if (uri.includes('kept-')) throw new Error('busy');
      return real(uri, options);
    });
    try {
      useTranscriptStore.setState({ isLoaded: false });
      await useTranscriptStore.getState().loadTranscripts();
      expect(useTranscriptStore.getState().erasureNotice).toMatch(/could not be erased yet/);
    } finally {
      jest.mocked(FileSystem.deleteAsync).mockImplementation(real);
    }
    useTranscriptStore.setState({ isLoaded: false });
    await useTranscriptStore.getState().loadTranscripts();
    expect(useTranscriptStore.getState().erasureNotice).toBeNull();
    expect(listKeptTakeAudio()).toEqual([]);
  });

  it('loading History deletes recordings kept past seven days', async () => {
    writeFileSync(fileURLToPath(`${FileSystem.cacheDirectory}old.m4a`), 'old audio');
    await keepTakeAudio({
      id: '1766300000000-old',
      sourceUri: `${FileSystem.cacheDirectory}old.m4a`,
      now: Date.now() - 8 * 24 * 60 * 60 * 1000,
    });
    const [old] = listKeptTakeAudio();
    useTranscriptStore.setState({ isLoaded: false });
    await useTranscriptStore.getState().loadTranscripts();
    expect(existsSync(fileURLToPath(old.uri!))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  describe('a settled winner', () => {
    const contextFor = (keepAudio: boolean) =>
      encodeNativeAppContext({
        route: { provider: 'cloud' } as never,
        language: null,
        localModel: null,
        cleanupEnabled: true,
        usageIdentity: null,
        ...(keepAudio ? { keepAudio: true as const } : {}),
      });
    const recordingOf = (id: string) => {
      const file = `${FileSystem.cacheDirectory}${id}.m4a`;
      writeFileSync(fileURLToPath(file), `audio ${id}`);
      return file;
    };

    it('keeps its recording before releasing it when its take asked for a copy', async () => {
      mockTake.context = contextFor(true);
      mockTake.audio = recordingOf('1766300000000-kk');
      await useTranscriptStore.getState().saveTakeWinner('1766300000000-kk');
      expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['1766300000000-kk']);
      expect(mockRelease).toHaveBeenCalledTimes(1);
    });

    it('keeps nothing when its take did not ask for a copy', async () => {
      mockTake.context = contextFor(false);
      mockTake.audio = recordingOf('1766300000000-nn');
      await useTranscriptStore.getState().saveTakeWinner('1766300000000-nn');
      expect(listKeptTakeAudio()).toEqual([]);
      expect(mockRelease).toHaveBeenCalledTimes(1);
    });
  });

  it('Clear reports a kept recording it could not erase', async () => {
    await keep('1766300000000-ss');
    const real = jest.mocked(FileSystem.deleteAsync).getMockImplementation()!;
    jest.mocked(FileSystem.deleteAsync).mockImplementation(async (uri, options) => {
      if (uri.includes('kept-')) throw new Error('busy');
      return real(uri, options);
    });
    try {
      await expect(useTranscriptStore.getState().clearTranscripts()).rejects.toThrow(
        'some recovery data could not be erased',
      );
    } finally {
      jest.mocked(FileSystem.deleteAsync).mockImplementation(real);
    }
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['1766300000000-ss']);
    await eraseKeptTakeAudio();
  });

  it('a cloud tombstone deletes the row’s kept recording', async () => {
    await useTranscriptStore.getState().addTranscript({
      id: '1766300000000-tt',
      text: 'Gone',
      provider: 'cloud',
      jobId: 'tt',
    });
    const kept = await keep('1766300000000-tt');
    await useTranscriptStore.getState().applySyncedTranscriptions([
      {
        id: 'cloud-tt',
        client_transcription_id: '1766300000000-tt',
        text: 'Gone',
        deleted_at: new Date().toISOString(),
      } as never,
    ]);
    expect(existsSync(fileURLToPath(kept))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });
});
