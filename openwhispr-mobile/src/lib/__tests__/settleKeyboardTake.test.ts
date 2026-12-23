import { settleKeyboardTake } from '../settleKeyboardTake';
import type { Transcript } from '@/types';

const row: Transcript = {
  id: 'take-42',
  jobId: 'take-42',
  text: 'Hello there.',
  originalText: 'um hello there',
  provider: 'cloud',
  requestContext: 'keyboard',
  keyboardTone: 'formal',
  status: 'completed',
  retryCount: 0,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
};

function rig() {
  let payload: string | undefined;
  let acknowledged = false;
  const operations: string[] = [];
  const authority = {
    recordVerdict: (
      _id: string,
      _ordinal: number,
      verdict: { kind: 'failure' | 'silence' } | { kind: 'success'; payload: string },
    ) => {
      operations.push('settle');
      if (verdict.kind === 'success') payload = verdict.payload;
      return 0;
    },
    recordRecoveredSuccess: (_id: string, _ordinal: number, ids: string[], text: string) => {
      expect(ids).toEqual(['transfer-42']);
      operations.push('settle');
      payload = text;
      return 0;
    },
    readWinner: () =>
      payload
        ? {
            ordinal: 0,
            version: 'winner-42',
            silent: false,
            historyAcknowledged: acknowledged,
            payload,
          }
        : null,
    stageKeyboardDelivery: () => {
      operations.push('stage');
    },
    copyInitial: async () => {
      operations.push('copy');
    },
  };
  return {
    authority,
    operations,
    save: async () => {
      operations.push('history');
      acknowledged = true;
    },
  };
}

it('settles the captured text, saves History, then stages and copies once', async () => {
  const { authority, operations, save } = rig();
  await expect(
    settleKeyboardTake(authority, row, save, () => true, ['transfer-42']),
  ).resolves.toEqual({
    staged: true,
  });
  expect(operations).toEqual(['settle', 'history', 'stage', 'copy']);
  expect(JSON.parse(authority.readWinner()!.payload!)).toEqual(row);
});

it('does not deliver a superseded take, but still saves its winner', async () => {
  const { authority, operations, save } = rig();
  await expect(
    settleKeyboardTake(authority, row, save, () => false, ['transfer-42']),
  ).resolves.toEqual({
    staged: false,
  });
  expect(operations).toEqual(['settle', 'history']);
});

it('leaves a winning payload untouched when History refuses it', async () => {
  const { authority, operations } = rig();
  await expect(
    settleKeyboardTake(
      authority,
      row,
      async () => {
        throw new Error('disk full');
      },
      () => true,
      ['transfer-42'],
    ),
  ).rejects.toThrow('disk full');
  expect(operations).toEqual(['settle']);
  expect(JSON.parse(authority.readWinner()!.payload!).text).toBe('Hello there.');
});

it('does not stage when History did not acknowledge the winner', async () => {
  const { authority, operations } = rig();
  await expect(
    settleKeyboardTake(
      authority,
      row,
      async () => undefined,
      () => true,
      ['transfer-42'],
    ),
  ).rejects.toThrow('History has not acknowledged the winning take.');
  expect(operations).toEqual(['settle']);
});

it('does not copy if the native stage refuses ownership', async () => {
  const { authority, operations, save } = rig();
  authority.stageKeyboardDelivery = () => {
    throw new Error('owner changed');
  };
  await expect(
    settleKeyboardTake(authority, row, save, () => true, ['transfer-42']),
  ).rejects.toThrow('owner changed');
  expect(operations).toEqual(['settle', 'history']);
});

// Automatic: the local attempt that took over is the winner, and it is delivered like any winner.
it('stages and copies a fallback attempt that won under its own ordinal', async () => {
  const { authority, operations, save } = rig();
  const readWinner = authority.readWinner;
  authority.readWinner = () => {
    const winner = readWinner();
    return winner && { ...winner, ordinal: 1 };
  };
  await expect(
    settleKeyboardTake(authority, { ...row, provider: 'local' }, save, () => true, [], 1),
  ).resolves.toEqual({ staged: true });
  expect(operations).toEqual(['settle', 'history', 'stage', 'copy']);
});

it('does not deliver a winner from a different attempt than the one that finished', async () => {
  const { authority, operations, save } = rig();
  await expect(
    settleKeyboardTake(authority, row, save, () => true, ['transfer-42'], 1),
  ).resolves.toEqual({ staged: false });
  expect(operations).toEqual(['settle', 'history']);
});
