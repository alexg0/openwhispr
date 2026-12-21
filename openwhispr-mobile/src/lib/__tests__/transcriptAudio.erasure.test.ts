jest.mock('expo-file-system/legacy', () => {
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const url = require('url') as typeof import('url');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhispr-audio-erasure-'));
  return {
    cacheDirectory: url.pathToFileURL(`${root}/`).href,
    documentDirectory: url.pathToFileURL(`${root}/`).href,
    deleteAsync: jest.fn(async (uri: string) => {
      await fs.promises.rm(url.fileURLToPath(uri), { force: true });
    }),
    getInfoAsync: jest.fn(async (uri: string) => ({
      exists: fs.existsSync(url.fileURLToPath(uri)),
    })),
  };
});

import * as FileSystem from 'expo-file-system/legacy';
import { deleteManagedTranscriptAudio } from '../transcriptAudio';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';

afterAll(() => rmSync(fileURLToPath(FileSystem.cacheDirectory!), { recursive: true, force: true }));

test('Clear leaves files outside the managed recording directory untouched', async () => {
  const directory = fileURLToPath(FileSystem.cacheDirectory!);
  const outside = `${directory}/notes.m4a`;
  writeFileSync(outside, 'personal recording');
  await deleteManagedTranscriptAudio(`${FileSystem.cacheDirectory}transcript-audio/../notes.m4a`);
  expect(existsSync(outside)).toBe(true);
});

test('Clear reports a managed recording that still exists after deletion', async () => {
  const uri = `${FileSystem.cacheDirectory}transcript-audio/1700000010000.m4a`;
  const path = fileURLToPath(uri);
  mkdirSync(fileURLToPath(`${FileSystem.cacheDirectory}transcript-audio/`), { recursive: true });
  writeFileSync(path, 'retained recording');
  jest.mocked(FileSystem.deleteAsync).mockResolvedValueOnce(undefined);
  await expect(deleteManagedTranscriptAudio(uri)).rejects.toThrow('could not be erased');
  expect(existsSync(path)).toBe(true);
  await expect(deleteManagedTranscriptAudio(uri)).resolves.toBeUndefined();
  expect(existsSync(path)).toBe(false);
});
