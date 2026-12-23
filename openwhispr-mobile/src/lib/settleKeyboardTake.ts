import type { TakeWinner } from '../../modules/app-group-storage/src';
import type { Transcript } from '@/types';
import { recordNativeSuccess, type NativeSuccessAuthority } from './recordNativeSuccess';

interface KeyboardTakeAuthority extends NativeSuccessAuthority {
  readWinner(id: string): TakeWinner | null;
  stageKeyboardDelivery(id: string, version: string): void;
  copyInitial(id: string, version: string): Promise<void>;
}

export async function settleKeyboardTake(
  authority: KeyboardTakeAuthority,
  row: Transcript,
  saveWinner: (id: string) => Promise<unknown>,
  isCurrent: () => boolean,
  transferIds?: string[],
  ordinal = 0,
): Promise<{ staged: boolean; copyError?: unknown }> {
  const payload = JSON.stringify(row);
  recordNativeSuccess(authority, row, ordinal, transferIds);
  const winner = authority.readWinner(row.id);
  if (!winner) return { staged: false };
  await saveWinner(row.id);
  const persisted = authority.readWinner(row.id);
  if (!persisted || persisted.version !== winner.version || !persisted.historyAcknowledged)
    throw new Error('History has not acknowledged the winning take.');
  if (winner.ordinal !== ordinal || winner.silent || winner.payload !== payload || !isCurrent())
    return { staged: false };
  authority.stageKeyboardDelivery(row.id, winner.version);
  try {
    await authority.copyInitial(row.id, winner.version);
    return { staged: true };
  } catch (copyError) {
    return { staged: true, copyError };
  }
}
