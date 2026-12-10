import type { TakeVerdict } from '../../modules/app-group-storage/src';
import type { Transcript } from '@/types';

export interface NativeSuccessAuthority {
  recordVerdict(id: string, ordinal: number, verdict: TakeVerdict): number | null;
  recordRecoveredSuccess(
    id: string,
    ordinal: number,
    transferIds: string[],
    payload: string,
  ): number | null;
}

export function recordNativeSuccess(
  authority: NativeSuccessAuthority,
  row: Transcript,
  ordinal: number,
  transferIds?: string[],
): number | null {
  const payload = JSON.stringify(row);
  if (row.provider === 'local')
    return authority.recordVerdict(row.id, ordinal, { kind: 'success', payload });
  if (!transferIds?.length || transferIds.some((id) => !id)) {
    throw new Error('The successful transfer identity is unavailable.');
  }
  return authority.recordRecoveredSuccess(row.id, ordinal, transferIds, payload);
}
