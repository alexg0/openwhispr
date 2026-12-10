jest.mock('expo-sqlite/localStorage/install', () => ({}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('@/services/providers/ProviderCredentials', () => ({
  clearProviderCredentials: jest.fn(),
}));

import { StorageService } from '@/services/storage/StorageService';
import { saveHistoryWinner, type HistoryWinnerAuthority } from '../historyWinner';
import type { TakeWinner } from '../../../modules/app-group-storage/src';
import type { Transcript } from '@/types';

const row: Transcript = {
  id: 'take-42',
  text: 'We met Monday.',
  originalText: 'we met monday',
  run: { speechModel: 'whisper-1', textModel: 'gpt-4.1-mini', transcribeMs: 1200, cleanupMs: 350 },
  createdAt: 1731000000000,
  updatedAt: 1731000001500,
  provider: 'cloud',
  status: 'completed',
  audioUrl: 'file:///recordings/take-42.m4a',
};
const winner: TakeWinner = {
  ordinal: 0,
  version: 'winner-42',
  silent: false,
  historyAcknowledged: false,
  payload: JSON.stringify(row),
};
let values: Map<string, string>;
let refuseWrite: boolean;
let hideRead: boolean;
let currentWinner: TakeWinner | null;
let acknowledgements: string[];
let authority: HistoryWinnerAuthority;

beforeEach(() => {
  values = new Map();
  refuseWrite = false;
  hideRead = false;
  currentWinner = winner;
  acknowledgements = [];
  Object.defineProperty(global, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => (hideRead ? null : (values.get(key) ?? null)),
      setItem: (key: string, value: string) => {
        if (refuseWrite) throw new Error('Storage refused the write');
        values.set(key, value);
      },
      removeItem: (key: string) => values.delete(key),
    },
  });
  authority = {
    readWinner: () => currentWinner,
    acknowledgeHistory: (id, version) => {
      const persisted = [...values.values()].find((value) => value.includes('We met Monday.'));
      expect(persisted).toBeDefined();
      acknowledgements.push(`${id}:${version}`);
    },
  };
});

it('saves and reads the immutable winning History row before acknowledgement', async () => {
  const saved = await saveHistoryWinner(authority, 'take-42', []);
  expect(saved).toEqual([{ ...row, retryCount: 0, takeWinnerVersion: 'winner-42' }]);
  expect(await StorageService.getTranscripts()).toEqual(saved);
  expect(acknowledgements).toEqual(['take-42:winner-42']);
});

it('does not acknowledge a winner when its account changes after the History write', async () => {
  let current = true;
  const save = StorageService.saveTranscripts.bind(StorageService);
  const spy = jest.spyOn(StorageService, 'saveTranscripts').mockImplementation(async (rows) => {
    await save(rows);
    current = false;
  });
  try {
    expect(await saveHistoryWinner(authority, 'take-42', [], () => current)).toBeNull();
    expect(acknowledgements).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it('keeps the winner available when the History write is refused', async () => {
  refuseWrite = true;
  await expect(saveHistoryWinner(authority, 'take-42', [])).rejects.toThrow('Storage refused');
  expect(acknowledgements).toEqual([]);
  expect(currentWinner).toEqual(winner);
  refuseWrite = false;
  await saveHistoryWinner(authority, 'take-42', []);
  expect(acknowledgements).toEqual(['take-42:winner-42']);
});

it('does not acknowledge a row the storage read cannot see and resumes without replacing it', async () => {
  hideRead = true;
  await expect(saveHistoryWinner(authority, 'take-42', [])).rejects.toThrow(
    'History did not retain',
  );
  expect(acknowledgements).toEqual([]);
  hideRead = false;
  const stored = await StorageService.getTranscripts();
  await saveHistoryWinner(authority, 'take-42', stored);
  expect(await StorageService.getTranscripts()).toEqual([
    { ...row, retryCount: 0, takeWinnerVersion: 'winner-42' },
  ]);
  expect(acknowledgements).toEqual(['take-42:winner-42']);
});

it('never replaces an already completed History row with a different winner', async () => {
  const completed = { ...row, text: 'Edited later.' };
  await StorageService.saveTranscripts([completed]);
  await expect(saveHistoryWinner(authority, 'take-42', [completed])).rejects.toThrow(
    'different completed take',
  );
  expect(await StorageService.getTranscripts()).toEqual([completed]);
  expect(acknowledgements).toEqual([]);
});

it('does not acknowledge a take withdrawn between the History write and readback', async () => {
  let reads = 0;
  authority.readWinner = () => (++reads === 1 ? winner : null);
  await expect(saveHistoryWinner(authority, 'take-42', [])).rejects.toThrow('no longer available');
  expect(acknowledgements).toEqual([]);
});

it('replaces the retryable failed row with the exact winning result', async () => {
  const failed: Transcript = {
    ...row,
    text: '',
    status: 'failed',
    errorMessage: 'Network unavailable',
  };
  await StorageService.saveTranscripts([failed]);
  const saved = await saveHistoryWinner(authority, 'take-42', [failed]);
  expect(saved).toEqual([{ ...row, retryCount: 0, takeWinnerVersion: 'winner-42' }]);
  expect(acknowledgements).toEqual(['take-42:winner-42']);
});

it('refuses a winner whose payload belongs to another take', async () => {
  currentWinner = { ...winner, payload: JSON.stringify({ ...row, id: 'take-43' }) };
  await expect(saveHistoryWinner(authority, 'take-42', [])).rejects.toThrow('incomplete');
  expect(await StorageService.getTranscripts()).toEqual([]);
  expect(acknowledgements).toEqual([]);
});

it('does not recreate a silent or already acknowledged take', async () => {
  currentWinner = { ...winner, silent: true };
  expect(await saveHistoryWinner(authority, 'take-42', [])).toBeNull();
  currentWinner = { ...winner, historyAcknowledged: true };
  expect(await saveHistoryWinner(authority, 'take-42', [])).toBeNull();
  expect(await StorageService.getTranscripts()).toEqual([]);
  expect(acknowledgements).toEqual([]);
});
