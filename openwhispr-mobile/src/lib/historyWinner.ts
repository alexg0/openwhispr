import type { TakeWinner } from '../../modules/app-group-storage/src';
import type { Transcript } from '../types';
import { StorageService } from '../services/storage/StorageService';

export interface HistoryWinnerAuthority {
  readWinner(id: string): TakeWinner | null;
  acknowledgeHistory(id: string, version: string): void;
}

export async function saveHistoryWinner(
  authority: HistoryWinnerAuthority,
  takeId: string,
  existing: Transcript[],
  mayWrite: () => boolean = () => true,
): Promise<Transcript[] | null> {
  if (!mayWrite()) return null;
  const winner = authority.readWinner(takeId);
  if (!winner || winner.silent || winner.historyAcknowledged) return null;
  if (!winner.payload || !winner.version) throw new Error('The winning take is incomplete.');
  let row: Transcript;
  try {
    row = JSON.parse(winner.payload) as Transcript;
  } catch {
    throw new Error('The winning take is incomplete.');
  }
  if (
    !row ||
    row.id !== takeId ||
    typeof row.text !== 'string' ||
    !row.text.trim() ||
    typeof row.originalText !== 'string' ||
    !Number.isFinite(row.createdAt) ||
    !Number.isFinite(row.updatedAt) ||
    !['cloud', 'local', 'byok'].includes(row.provider) ||
    row.status !== 'completed'
  ) {
    throw new Error('The winning take is incomplete.');
  }
  const candidate: Transcript = {
    ...row,
    retryCount: row.retryCount ?? 0,
    takeWinnerVersion: winner.version,
  };
  const current = existing.find((item) => item.id === takeId);
  if (
    current?.status !== 'failed' &&
    current &&
    JSON.stringify(current) !== JSON.stringify(candidate)
  ) {
    throw new Error('History already contains a different completed take.');
  }
  const next = [candidate, ...existing.filter((item) => item.id !== takeId)];
  if (!mayWrite()) return null;
  if (!current || current.status === 'failed') await StorageService.saveTranscripts(next);
  if (!mayWrite()) return null;
  const readback = await StorageService.getTranscripts();
  if (!mayWrite()) return null;
  const saved = readback.filter((item) => item.id === takeId);
  if (saved.length !== 1 || JSON.stringify(saved[0]) !== JSON.stringify(candidate)) {
    throw new Error('History did not retain the winning take.');
  }
  const stillWinner = authority.readWinner(takeId);
  if (
    !stillWinner ||
    stillWinner.version !== winner.version ||
    stillWinner.payload !== winner.payload
  ) {
    throw new Error('The winning take is no longer available.');
  }
  if (!mayWrite()) return null;
  authority.acknowledgeHistory(takeId, winner.version);
  return readback;
}
