import type { TakeVerdict, TakeWinner } from '../../modules/app-group-storage/src';
import type { Transcript } from '@/types';

interface AppTakeAuthority {
  recordVerdict(id: string, ordinal: number, verdict: TakeVerdict): number | null;
  readWinner(id: string): TakeWinner | null;
  copyAppInitial(id: string, version: string): Promise<boolean>;
  claimAppDelivery(id: string, version: string): string | null;
}

export async function settleAppTake(input: {
  authority: AppTakeAuthority;
  row: Transcript;
  ordinal: number;
  saveWinner: (id: string) => Promise<boolean>;
  isCurrent: () => boolean;
  delivery: 'copy' | 'insert';
  insert: (text: string) => void;
}): Promise<'waiting' | 'saved' | 'delivered'> {
  const { authority, row, ordinal } = input;
  const payload = JSON.stringify(row);
  authority.recordVerdict(row.id, ordinal, { kind: 'success', payload });
  const winner = authority.readWinner(row.id);
  if (!winner) return 'waiting';
  if (winner.silent) return 'saved';
  if (!(await input.saveWinner(row.id))) throw new Error('History has not saved the winning take.');
  const persisted = authority.readWinner(row.id);
  if (!persisted || persisted.version !== winner.version || !persisted.historyAcknowledged)
    throw new Error('History has not acknowledged the winning take.');
  if (ordinal !== 0 || winner.ordinal !== 0 || winner.payload !== payload || !input.isCurrent())
    return 'saved';
  if (input.delivery === 'copy') {
    return (await authority.copyAppInitial(row.id, winner.version)) ? 'delivered' : 'saved';
  }
  const text = authority.claimAppDelivery(row.id, winner.version);
  if (!text) return 'saved';
  input.insert(text);
  return 'delivered';
}
