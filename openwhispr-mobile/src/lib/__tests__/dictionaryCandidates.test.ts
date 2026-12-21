// OPEN-22: the app takes what the keyboard judged, honouring Auto-learn and the signed-in account.
let mockDrained = '[]';
let mockAutoLearn: boolean | undefined = true;
let mockUserId: string | null = 'user-1';
const mockAdd = jest.fn((c: unknown[]) => c.length);

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { drainDictionaryCandidates: () => mockDrained },
}));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: mockUserId ? { id: mockUserId } : null }) },
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: { autoLearnCorrections: mockAutoLearn } }) },
}));
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: { getState: () => ({ addAutoAddedWords: mockAdd }) },
}));

import { importDictionaryCandidates } from '../dictionaryCandidates';

const file = (items: object[]): string => JSON.stringify(items);

beforeEach(() => {
  mockDrained = '[]';
  mockAutoLearn = true;
  mockUserId = 'user-1';
  mockAdd.mockClear();
});

it('adds the words the keyboard judged, with their reasons', () => {
  mockDrained = file([
    { word: 'Grafana', reason: 'speech', language: 'en', at: 1, account: 'user-1' },
    { word: 'kubectl', reason: 'cleanup', language: 'en', at: 2 },
  ]);

  expect(importDictionaryCandidates()).toBe(2);
  expect(mockAdd).toHaveBeenCalledWith([
    { word: 'Grafana', reason: 'speech' },
    { word: 'kubectl', reason: 'cleanup' },
  ]);
});

it('drops them when Auto-learn from Corrections is off', () => {
  mockAutoLearn = false;
  mockDrained = file([{ word: 'Grafana', reason: 'speech', at: 1 }]);

  expect(importDictionaryCandidates()).toBe(0);
  expect(mockAdd).not.toHaveBeenCalled();
});

it("drops another account's words", () => {
  mockDrained = file([{ word: 'Grafana', reason: 'speech', at: 1, account: 'user-2' }]);

  expect(importDictionaryCandidates()).toBe(0);
  expect(mockAdd).not.toHaveBeenCalled();
});

it('ignores malformed entries and unreadable files', () => {
  mockDrained = file([
    { word: 5, reason: 'speech' },
    { word: 'Grafana', reason: 'other' },
  ]);
  expect(importDictionaryCandidates()).toBe(0);
  mockDrained = 'not json';
  expect(importDictionaryCandidates()).toBe(0);
  expect(mockAdd).not.toHaveBeenCalled();
});
