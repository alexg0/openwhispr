const mockKeptStore: { entries: unknown } = { entries: [] };
jest.mock('../../services/storage/StorageService', () => ({
  StorageService: {
    loadKeptTakeAudio: () => mockKeptStore.entries,
    saveKeptTakeAudio: (entries: unknown[]) => {
      mockKeptStore.entries = entries;
    },
  },
}));
const mockNative: { adapter: unknown } = { adapter: undefined };
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    get keptAudio() {
      return mockNative.adapter;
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
  keptAudioEpoch,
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
  mockNative.adapter = undefined;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('A kept take leaves its own copy and its source untouched', async () => {
  const source = recording('take-source.m4a');
  await keepTakeAudio({ id: takeId, sourceUri: source, fileName: 'take.m4a', now: 1000 });
  const [kept] = listKeptTakeAudio();
  expect(kept.expiresAt).toBe(1000 + 7 * DAY);
  expect(readFileSync(fileURLToPath(kept.uri!), 'utf8')).toBe('audio of take-source.m4a');
  expect(existsSync(fileURLToPath(source))).toBe(true);
});

test('A kept take that lives in the managed folder is still copied, so releasing it keeps the copy', async () => {
  const managed = `${FileSystem.cacheDirectory}transcript-audio/${takeId}.m4a`;
  await FileSystem.makeDirectoryAsync(`${FileSystem.cacheDirectory}transcript-audio/`);
  writeFileSync(fileURLToPath(managed), 'managed take');
  await keepTakeAudio({ id: takeId, sourceUri: managed, now: 1000 });
  rmSync(fileURLToPath(managed));
  const [kept] = listKeptTakeAudio();
  expect(kept.uri!).not.toContain(`/${takeId}.m4a`);
  expect(readFileSync(fileURLToPath(kept.uri!), 'utf8')).toBe('managed take');
});

test('The sweep deletes a copy once seven days have passed and keeps a younger one', async () => {
  await keepTakeAudio({ id: 'old', sourceUri: recording('old.m4a'), now: 0 });
  await keepTakeAudio({ id: 'young', sourceUri: recording('young.m4a'), now: 3 * DAY });
  const [old] = listKeptTakeAudio();
  await sweepKeptTakeAudio(KEPT_AUDIO_MS - 1);
  expect(existsSync(fileURLToPath(old.uri!))).toBe(true);
  await sweepKeptTakeAudio(KEPT_AUDIO_MS);
  expect(existsSync(fileURLToPath(old.uri!))).toBe(false);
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
  expect(existsSync(fileURLToPath(a.uri!))).toBe(false);
  expect(existsSync(fileURLToPath(b.uri!))).toBe(true);
  await eraseKeptTakeAudio();
  expect(existsSync(fileURLToPath(b.uri!))).toBe(false);
  expect(listKeptTakeAudio()).toEqual([]);
});

test('A Clear that lands while a copy is being made leaves no copy and no entry', async () => {
  const source = recording('racing.m4a');
  const copying = keepTakeAudio({ id: 'racing', sourceUri: source, now: 0 });
  await eraseKeptTakeAudio();
  await copying;
  expect(listKeptTakeAudio()).toEqual([]);
  expect(existsSync(`${root}transcript-audio/kept-racing.m4a`)).toBe(false);
});

test('A take that lost its ownership while the copy ran is erased, not registered', async () => {
  let owned = true;
  const copying = keepTakeAudio({
    id: 'moved',
    sourceUri: recording('moved.m4a'),
    now: 0,
    mayKeep: () => owned,
  });
  owned = false;
  await copying;
  expect(listKeptTakeAudio()).toEqual([]);
  expect(existsSync(`${root}transcript-audio/kept-moved.m4a`)).toBe(false);
});

test('A copy left half-made by a crash is erased by the next sweep', async () => {
  const uri = `${FileSystem.cacheDirectory}transcript-audio/kept-crashed.m4a`;
  await FileSystem.makeDirectoryAsync(`${FileSystem.cacheDirectory}transcript-audio/`);
  writeFileSync(fileURLToPath(uri), 'half a copy');
  mockKeptStore.entries = [{ id: 'crashed', uri, expiresAt: 7 * DAY, pending: true }];
  expect(keptTakeAudioFor('crashed', 1)).toBeUndefined();
  await sweepKeptTakeAudio(1);
  expect(existsSync(fileURLToPath(uri))).toBe(false);
  expect(listKeptTakeAudio()).toEqual([]);
});

test('Clear reports a copy it could not erase and keeps it listed for the next sweep', async () => {
  await keepTakeAudio({ id: 'stubborn', sourceUri: recording('stubborn.m4a'), now: 0 });
  jest.mocked(FileSystem.deleteAsync).mockRejectedValueOnce(new Error('busy'));
  await expect(eraseKeptTakeAudio()).resolves.toBe(false);
  expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['stubborn']);
  expect(keptTakeAudioFor('stubborn', 1)).toBeUndefined();
  await sweepKeptTakeAudio(1);
  expect(listKeptTakeAudio()).toEqual([]);
});

describe('with the phone’s protected folder', () => {
  const folder = (id: string) => `${root}native-${id}.m4a`;
  const adapter = (eraseFails = false) => ({
    available: () => true,
    keep: jest.fn(async (id: string, source: string) => {
      writeFileSync(folder(id), readFileSync(fileURLToPath(source)));
      return `file://${folder(id)}`;
    }),
    erase: jest.fn(async (id: string) => {
      if (eraseFails) return false;
      rmSync(folder(id), { force: true });
      return true;
    }),
  });

  test('a kept take is copied and erased by its id, never through the cache folder', async () => {
    const native = adapter();
    mockNative.adapter = native;
    await keepTakeAudio({ id: 'n1', sourceUri: recording('n1.m4a'), now: 0 });
    expect(native.keep).toHaveBeenCalledWith('n1', expect.stringContaining('n1.m4a'), 'm4a');
    expect(existsSync(folder('n1'))).toBe(true);
    await eraseKeptTakeAudio(['n1']);
    expect(native.erase).toHaveBeenCalledWith('n1');
    expect(existsSync(folder('n1'))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  test('a copy the folder could not erase stays listed and is retried by the sweep', async () => {
    mockNative.adapter = adapter(true);
    await keepTakeAudio({ id: 'n2', sourceUri: recording('n2.m4a'), now: 0 });
    await expect(eraseKeptTakeAudio()).resolves.toBe(false);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['n2']);
    mockNative.adapter = adapter();
    await sweepKeptTakeAudio(1);
    expect(listKeptTakeAudio()).toEqual([]);
    expect(existsSync(folder('n2'))).toBe(false);
  });
});

describe('Clear, the History sweep and a copy that publishes late', () => {
  const folder = (id: string) => `${root}barrier-${id}.m4a`;
  function gatedAdapter() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let eraseFailures = 0;
    const adapter = {
      available: () => true,
      keep: jest.fn(async (id: string, source: string) => {
        await gate;
        writeFileSync(folder(id), readFileSync(fileURLToPath(source)));
        return `file://${folder(id)}`;
      }),
      erase: jest.fn(async (id: string) => {
        if (eraseFailures > 0) {
          eraseFailures -= 1;
          return false;
        }
        rmSync(folder(id), { force: true });
        return true;
      }),
    };
    return {
      adapter,
      release: () => release(),
      failNextErases: (count: number) => {
        eraseFailures = count;
      },
    };
  }

  test('the sweep leaves a Cleared in-flight copy to its writer, which erases what it publishes', async () => {
    const { adapter, release } = gatedAdapter();
    mockNative.adapter = adapter;
    const keeping = keepTakeAudio({ id: 'b1', sourceUri: recording('b1.m4a'), now: 0 });
    await expect(eraseKeptTakeAudio()).resolves.toBe(false);
    await sweepKeptTakeAudio(8 * DAY);
    expect(adapter.erase).not.toHaveBeenCalled();
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['b1']);
    release();
    await keeping;
    expect(existsSync(folder('b1'))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  test('a published copy whose unlink fails stays listed and a later sweep removes it', async () => {
    const { adapter, release, failNextErases } = gatedAdapter();
    mockNative.adapter = adapter;
    const keeping = keepTakeAudio({ id: 'b2', sourceUri: recording('b2.m4a'), now: 0 });
    await eraseKeptTakeAudio();
    failNextErases(1);
    release();
    await keeping;
    expect(existsSync(folder('b2'))).toBe(true);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['b2']);
    await sweepKeptTakeAudio(1);
    expect(existsSync(folder('b2'))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  test('after a restart the entry Clear left for a copy that died is erased by the first sweep', async () => {
    const native = gatedAdapter();
    mockNative.adapter = native.adapter;
    writeFileSync(folder('b3'), 'published before the process stopped');
    mockKeptStore.entries = [{ id: 'b3', expiresAt: 0, pending: true }];
    await sweepKeptTakeAudio(1);
    expect(existsSync(folder('b3'))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });
});

describe('a copy is erased by the backend that wrote it', () => {
  const folder = (id: string) => `${root}native-${id}.m4a`;
  const nativeAdapter = () => ({
    available: () => true,
    keep: jest.fn(async (id: string, source: string) => {
      writeFileSync(folder(id), readFileSync(fileURLToPath(source)));
      return `file://${folder(id)}`;
    }),
    erase: jest.fn(async (id: string) => {
      rmSync(folder(id), { force: true });
      return true;
    }),
  });

  test('a cache copy is deleted from the cache after the native folder becomes available', async () => {
    await keepTakeAudio({ id: 'old-binary', sourceUri: recording('ob.m4a'), now: 0 });
    const [kept] = listKeptTakeAudio();
    const native = nativeAdapter();
    mockNative.adapter = native;
    await expect(eraseKeptTakeAudio(['old-binary'])).resolves.toBe(true);
    expect(native.erase).not.toHaveBeenCalled();
    expect(existsSync(fileURLToPath(kept.uri!))).toBe(false);
  });

  test('a native copy stays listed as not erased while the native module is gone', async () => {
    mockNative.adapter = nativeAdapter();
    await keepTakeAudio({ id: 'native-lost', sourceUri: recording('nl.m4a'), now: 0 });
    mockNative.adapter = undefined;
    await expect(eraseKeptTakeAudio(['native-lost'])).resolves.toBe(false);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['native-lost']);
    expect(existsSync(folder('native-lost'))).toBe(true);
    mockNative.adapter = nativeAdapter();
    await sweepKeptTakeAudio(1);
    expect(existsSync(folder('native-lost'))).toBe(false);
    expect(listKeptTakeAudio()).toEqual([]);
  });

  test('an entry that names no copy to delete is never reported erased', async () => {
    mockKeptStore.entries = [{ id: 'bare', backend: 'cache', expiresAt: 0 }];
    await expect(eraseKeptTakeAudio(['bare'])).resolves.toBe(false);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['bare']);
  });
});

// OPEN-72: an entry written before the writer was recorded names a path and no backend.
describe('an entry from before the writer was recorded', () => {
  const nativePath = (id: string) => `${root}native-${id}.m4a`;
  const nativeAdapter = () => ({
    available: () => true,
    keep: jest.fn(),
    erase: jest.fn(async (id: string) => {
      rmSync(nativePath(id), { force: true });
      return true;
    }),
  });

  test('a native-path copy is erased by the native writer, never reported gone on a cache no-op', async () => {
    writeFileSync(nativePath('legacy-native'), 'audio');
    mockKeptStore.entries = [
      { id: 'legacy-native', uri: `file://${nativePath('legacy-native')}`, expiresAt: 0 },
    ];
    const native = nativeAdapter();
    mockNative.adapter = native;
    await expect(eraseKeptTakeAudio(['legacy-native'])).resolves.toBe(true);
    expect(native.erase).toHaveBeenCalledWith('legacy-native');
    expect(existsSync(nativePath('legacy-native'))).toBe(false);
  });

  test('the same copy stays listed as not erased while the native writer is unavailable', async () => {
    writeFileSync(nativePath('legacy-stuck'), 'audio');
    mockKeptStore.entries = [
      { id: 'legacy-stuck', uri: `file://${nativePath('legacy-stuck')}`, expiresAt: 0 },
    ];
    await expect(eraseKeptTakeAudio(['legacy-stuck'])).resolves.toBe(false);
    expect(listKeptTakeAudio().map((entry) => entry.id)).toEqual(['legacy-stuck']);
    expect(existsSync(nativePath('legacy-stuck'))).toBe(true);
  });

  test('a cache-path copy is deleted from the cache', async () => {
    const managed = `${FileSystem.cacheDirectory}transcript-audio/kept-legacy-cache.m4a`;
    await FileSystem.makeDirectoryAsync(`${FileSystem.cacheDirectory}transcript-audio/`, {
      intermediates: true,
    });
    writeFileSync(fileURLToPath(managed), 'audio');
    mockKeptStore.entries = [{ id: 'legacy-cache', uri: managed, expiresAt: 0 }];
    await expect(eraseKeptTakeAudio(['legacy-cache'])).resolves.toBe(true);
    expect(existsSync(fileURLToPath(managed))).toBe(false);
  });
});

describe('an index that cannot be read', () => {
  const entries = [{ id: 'held', backend: 'native', expiresAt: 0 }];

  test.each([
    ['text that is not a list', 'garbled'],
    ['a list with an entry that names no take', [{ id: 'held', expiresAt: 0 }, { expiresAt: 5 }]],
  ])('is not treated as empty: %s', async (_name, stored) => {
    mockKeptStore.entries = stored;
    await expect(eraseKeptTakeAudio(['held'])).resolves.toBe(false);
    await expect(sweepKeptTakeAudio(10)).resolves.toBe(false);
    await keepTakeAudio({ id: 'new-take', sourceUri: recording('unreadable.m4a'), now: 0 });
    expect(mockKeptStore.entries).toBe(stored);
  });

  test('a readable index still erases normally', async () => {
    mockKeptStore.entries = entries;
    mockNative.adapter = {
      available: () => true,
      keep: jest.fn(),
      erase: jest.fn(async () => true),
    };
    await expect(sweepKeptTakeAudio(10)).resolves.toBe(true);
    expect(listKeptTakeAudio()).toEqual([]);
  });
});

test('a finalizer that began before Clear cannot keep its audio once Clear has run', async () => {
  const epoch = keptAudioEpoch();
  const source = recording('late-finalizer.m4a');
  await eraseKeptTakeAudio();
  await keepTakeAudio({ id: 'late', sourceUri: source, mayKeep: () => keptAudioEpoch() === epoch });
  expect(listKeptTakeAudio()).toEqual([]);
  expect(existsSync(`${root}transcript-audio/kept-late.m4a`)).toBe(false);
  await eraseKeptTakeAudio(['other']);
  expect(keptAudioEpoch()).toBe(epoch + 1);
});
