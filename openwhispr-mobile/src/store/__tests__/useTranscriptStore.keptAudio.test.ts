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

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(),
    removeItem: jest.fn(),
    takeAuthority: {
      clear: jest.fn(),
      cancel: jest.fn(),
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
import { useTranscriptStore } from '../useTranscriptStore';

// The captain chose to keep successful dictation audio for seven days; Clear and a deleted row
// must take the kept copy with them.
async function keep(id: string): Promise<string> {
  writeFileSync(fileURLToPath(`${FileSystem.cacheDirectory}${id}.m4a`), `audio ${id}`);
  await keepTakeAudio({ id, sourceUri: `${FileSystem.cacheDirectory}${id}.m4a` });
  return listKeptTakeAudio().find((entry) => entry.id === id)!.uri;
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
    expect(existsSync(fileURLToPath(old.uri))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });
});
