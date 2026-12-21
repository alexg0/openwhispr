// Intent: Clear's covered-audio erasure is bound to the History snapshot it was proved against (OPEN-56).
const mockErase = jest.fn();
const mockRead = jest.fn();
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_: string, value: string) => `digest:${value.length}`,
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { takeAuthority: { erasePendingAudio: (...a: unknown[]) => mockErase(...a) } },
}));
jest.mock('../../services/storage/StorageService', () => ({
  StorageService: { getTranscripts: () => mockRead() },
}));

import { erasePendingVerifiedAudio } from '../erasePendingVerifiedAudio';

beforeEach(() => {
  mockErase.mockReset();
  mockRead.mockReset();
});

it('hands native the exact History snapshot and returns the refused takes', async () => {
  mockRead.mockResolvedValue([]);
  mockErase.mockResolvedValue(['1700000000021-held']);
  await expect(erasePendingVerifiedAudio()).resolves.toEqual(['1700000000021-held']);
  expect(mockErase).toHaveBeenCalledWith('[]', 'digest:2');
});

it('removes nothing when History changes before native code runs', async () => {
  mockRead.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'late' }]);
  await expect(erasePendingVerifiedAudio()).rejects.toThrow('History changed before');
  expect(mockErase).not.toHaveBeenCalled();
});

it('reports a History change that lands during the native call', async () => {
  mockRead
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 'late' }]);
  mockErase.mockResolvedValue([]);
  await expect(erasePendingVerifiedAudio()).rejects.toThrow('History changed while');
});
