// Intent: direct-outbox deletion goes through the History-bound ownership proof (OPEN-56).
const mockErase = jest.fn();
const mockRead = jest.fn();
const mockEraseJob = jest.fn();
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_: string, value: string) => `digest:${value.length}`,
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    takeAuthority: {
      eraseCoveredDirectOutbox: (...a: unknown[]) => mockErase(...a),
      eraseDirectOutboxJob: (...a: unknown[]) => mockEraseJob(...a),
    },
  },
}));
jest.mock('../../services/storage/StorageService', () => ({
  StorageService: { getTranscripts: () => mockRead() },
}));

import {
  eraseVerifiedDirectOutbox,
  eraseVerifiedDirectOutboxJob,
} from '../eraseVerifiedDirectOutbox';

const row = { id: '1700000000001-abc', text: 'hello', audioUrl: 'file:///direct/job1.m4a' };

beforeEach(() => {
  mockErase.mockReset();
  mockRead.mockReset();
  mockEraseJob.mockReset();
});

it('hands native the exact History snapshot and its digest', async () => {
  mockRead.mockResolvedValue([row]);
  await eraseVerifiedDirectOutbox();
  const history = JSON.stringify([row]);
  expect(mockErase).toHaveBeenCalledWith(history, `digest:${history.length}`);
});

it('removes nothing when History changes before native code runs', async () => {
  mockRead.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  await expect(eraseVerifiedDirectOutbox()).rejects.toThrow('History changed before');
  expect(mockErase).not.toHaveBeenCalled();
});

it('reports a History change that lands during the native call', async () => {
  mockRead.mockResolvedValueOnce([row]).mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  await expect(eraseVerifiedDirectOutbox()).rejects.toThrow('History changed while');
});

it('surfaces a native refusal', async () => {
  mockRead.mockResolvedValue([row]);
  mockErase.mockRejectedValue(new Error('refused'));
  await expect(eraseVerifiedDirectOutbox()).rejects.toThrow('refused');
});

it('hands native one job with the exact History snapshot and its digest', async () => {
  mockRead.mockResolvedValue([row]);
  await eraseVerifiedDirectOutboxJob('job1');
  const history = JSON.stringify([row]);
  expect(mockEraseJob).toHaveBeenCalledWith('job1', history, `digest:${history.length}`);
});

it('removes no job when History changes before native code runs', async () => {
  mockRead.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  await expect(eraseVerifiedDirectOutboxJob('job1')).rejects.toThrow('History changed before');
  expect(mockEraseJob).not.toHaveBeenCalled();
});

it('surfaces a native refusal of one job', async () => {
  mockRead.mockResolvedValue([row]);
  mockEraseJob.mockRejectedValue(new Error('refused'));
  await expect(eraseVerifiedDirectOutboxJob('job1')).rejects.toThrow('refused');
});
