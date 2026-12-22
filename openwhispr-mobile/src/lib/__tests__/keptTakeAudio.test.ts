// The captain chose to keep successful dictation audio on the phone for seven days (card
// "Keep audio from successful takes?"); deleting after that and on Clear is part of the choice.
const mockKeptStore: { entries: unknown } = { entries: [] };
jest.mock('../../services/storage/StorageService', () => ({
  StorageService: {
    loadKeptTakeAudio: () => mockKeptStore.entries,
    saveKeptTakeAudio: (entries: unknown[]) => {
      mockKeptStore.entries = entries;
    },
  },
}));
jest.mock('expo-file-system/legacy', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const url = require('url') as typeof import('url');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhispr-kept-audio-'));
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
  };
});

import * as FileSystem from 'expo-file-system/legacy';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import {
  KEPT_AUDIO_MS,
  eraseKeptTakeAudio,
  keepTakeAudio,
  keptTakeAudioFor,
  listKeptTakeAudio,
  sweepKeptTakeAudio,
} from '../keptTakeAudio';

const DAY = 24 * 60 * 60 * 1000;
const root = fileURLToPath(FileSystem.cacheDirectory!);
const takeId = '1766300000000-4a1f';

function recording(name: string): string {
  writeFileSync(`${root}${name}`, `audio of ${name}`);
  return `${FileSystem.cacheDirectory}${name}`;
}

beforeEach(() => {
  mockKeptStore.entries = [];
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('A kept take leaves its own copy and its source untouched', async () => {
  const source = recording('take-source.m4a');
  await keepTakeAudio({ id: takeId, sourceUri: source, fileName: 'take.m4a', now: 1000 });
  const [kept] = listKeptTakeAudio();
  expect(kept.expiresAt).toBe(1000 + 7 * DAY);
  expect(readFileSync(fileURLToPath(kept.uri), 'utf8')).toBe('audio of take-source.m4a');
  expect(existsSync(fileURLToPath(source))).toBe(true);
});

test('A kept take that lives in the managed folder is still copied, so releasing it keeps the copy', async () => {
  const managed = `${FileSystem.cacheDirectory}transcript-audio/${takeId}.m4a`;
  await FileSystem.makeDirectoryAsync(`${FileSystem.cacheDirectory}transcript-audio/`);
  writeFileSync(fileURLToPath(managed), 'managed take');
  await keepTakeAudio({ id: takeId, sourceUri: managed, now: 1000 });
  rmSync(fileURLToPath(managed));
  const [kept] = listKeptTakeAudio();
  expect(kept.uri).not.toContain(`/${takeId}.m4a`);
  expect(readFileSync(fileURLToPath(kept.uri), 'utf8')).toBe('managed take');
});

test('The sweep deletes a copy once seven days have passed and keeps a younger one', async () => {
  await keepTakeAudio({ id: 'old', sourceUri: recording('old.m4a'), now: 0 });
  await keepTakeAudio({ id: 'young', sourceUri: recording('young.m4a'), now: 3 * DAY });
  const [old] = listKeptTakeAudio();
  await sweepKeptTakeAudio(KEPT_AUDIO_MS - 1);
  expect(existsSync(fileURLToPath(old.uri))).toBe(true);
  await sweepKeptTakeAudio(KEPT_AUDIO_MS);
  expect(existsSync(fileURLToPath(old.uri))).toBe(false);
  expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['young']);
  expect(keptTakeAudioFor('old', KEPT_AUDIO_MS)).toBeUndefined();
});

test('A copy that cannot be erased stays listed for the next sweep', async () => {
  await keepTakeAudio({ id: 'stuck', sourceUri: recording('stuck.m4a'), now: 0 });
  jest.mocked(FileSystem.deleteAsync).mockResolvedValueOnce(undefined);
  await sweepKeptTakeAudio(8 * DAY);
  expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['stuck']);
  await sweepKeptTakeAudio(8 * DAY);
  expect(listKeptTakeAudio()).toEqual([]);
});

test('Clear deletes every kept copy and one deleted row deletes only its own', async () => {
  await keepTakeAudio({ id: 'a', sourceUri: recording('a.m4a'), now: 0 });
  await keepTakeAudio({ id: 'b', sourceUri: recording('b.m4a'), now: 0 });
  const [a, b] = listKeptTakeAudio();
  await eraseKeptTakeAudio(['a']);
  expect(existsSync(fileURLToPath(a.uri))).toBe(false);
  expect(existsSync(fileURLToPath(b.uri))).toBe(true);
  await eraseKeptTakeAudio();
  expect(existsSync(fileURLToPath(b.uri))).toBe(false);
  expect(listKeptTakeAudio()).toEqual([]);
});
