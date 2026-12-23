import { settleAppTake } from '../settleAppTake';
import type { Transcript } from '@/types';
import type { TakeVerdict, TakeWinner } from '../../../modules/app-group-storage/src';

const row: Transcript = {
  id: 'take-42',
  jobId: 'take-42',
  takeTracked: true,
  text: 'We met Monday.',
  originalText: 'we met monday',
  status: 'completed',
  provider: 'cloud',
  requestContext: 'recording',
  createdAt: 1731000000000,
  updatedAt: 1731000000500,
};
function setup() {
  let winner: TakeWinner | null = null;
  const authority = {
    recordVerdict: jest.fn(
      (_id: string, _ordinal: number, _verdict: TakeVerdict): number | null => null,
    ),
    recordRecoveredSuccess: jest.fn(
      (_id: string, ordinal: number, _ids: string[], payload: string): number | null => {
        winner = {
          ordinal,
          version: 'winner-42',
          payload,
          silent: false,
          historyAcknowledged: false,
        };
        return ordinal;
      },
    ),
    readWinner: jest.fn(() => winner),
    copyAppInitial: jest.fn(async () => true),
    claimAppDelivery: jest.fn(() => 'We met Monday.'),
  };
  const saveWinner = jest.fn(async () => {
    if (winner) winner = { ...winner, historyAcknowledged: true };
    return true;
  });
  return {
    row,
    authority,
    ordinal: 0,
    transferIds: ['transfer-42'],
    saveWinner,
    isCurrent: () => true,
    delivery: 'insert' as const,
    insert: jest.fn(),
  };
}
it('saves and acknowledges before claiming an original app insertion', async () => {
  const input = setup();
  await expect(settleAppTake(input)).resolves.toBe('delivered');
  expect(input.authority.recordRecoveredSuccess).toHaveBeenCalledWith(
    'take-42',
    0,
    ['transfer-42'],
    JSON.stringify(row),
  );
  expect(input.authority.recordVerdict).not.toHaveBeenCalled();
  expect(input.saveWinner).toHaveBeenCalledWith('take-42');
  expect(input.authority.claimAppDelivery).toHaveBeenCalledWith('take-42', 'winner-42');
  expect(input.insert).toHaveBeenCalledWith('We met Monday.');
  expect(input.saveWinner.mock.invocationCallOrder[0]).toBeLessThan(
    input.authority.claimAppDelivery.mock.invocationCallOrder[0],
  );
});
it('refuses a remote result without its completed transfer identity', async () => {
  const input = setup();
  await expect(settleAppTake({ ...input, transferIds: undefined })).rejects.toThrow(
    'successful transfer identity is unavailable',
  );
  expect(input.authority.recordRecoveredSuccess).not.toHaveBeenCalled();
  expect(input.saveWinner).not.toHaveBeenCalled();
  expect(input.insert).not.toHaveBeenCalled();
});
it('uses native copy for a Home recording', async () => {
  const input = setup();
  await expect(settleAppTake({ ...input, delivery: 'copy' })).resolves.toBe('delivered');
  expect(input.authority.copyAppInitial).toHaveBeenCalledWith('take-42', 'winner-42');
  expect(input.insert).not.toHaveBeenCalled();
});
it('never delivers a provisional retry, an old owner, or an unacknowledged winner', async () => {
  const provisional = setup();
  provisional.authority.recordRecoveredSuccess.mockImplementationOnce(() => null);
  await expect(settleAppTake({ ...provisional, ordinal: 1 })).resolves.toBe('waiting');
  expect(provisional.saveWinner).not.toHaveBeenCalled();
  const retry = setup();
  // A winning Offline fallback attempt is the take's result and reaches the field once, from memory.
  await expect(settleAppTake({ ...retry, ordinal: 1 })).resolves.toBe('delivered');
  expect(retry.insert).toHaveBeenCalledWith('We met Monday.');
  expect(retry.authority.claimAppDelivery).toHaveBeenCalledWith('take-42', 'winner-42');
  const old = setup();
  await expect(settleAppTake({ ...old, isCurrent: () => false })).resolves.toBe('saved');
  expect(old.insert).not.toHaveBeenCalled();
  const refused = setup();
  refused.saveWinner.mockResolvedValueOnce(false);
  await expect(settleAppTake(refused)).rejects.toThrow('History has not saved');
  expect(refused.authority.claimAppDelivery).not.toHaveBeenCalled();
  const notAcknowledged = setup();
  notAcknowledged.saveWinner.mockImplementationOnce(async () => true);
  await expect(settleAppTake(notAcknowledged)).rejects.toThrow('History has not acknowledged');
  expect(notAcknowledged.authority.claimAppDelivery).not.toHaveBeenCalled();
});
it('delivers a fallback winner through the same native copy claim as the first attempt', async () => {
  const copied = setup();
  await expect(settleAppTake({ ...copied, ordinal: 1, delivery: 'copy' })).resolves.toBe(
    'delivered',
  );
  expect(copied.authority.copyAppInitial).toHaveBeenCalledWith('take-42', 'winner-42');
  expect(copied.insert).not.toHaveBeenCalled();
  const refused = setup();
  refused.authority.claimAppDelivery.mockReturnValueOnce(null as never);
  await expect(settleAppTake({ ...refused, ordinal: 1 })).resolves.toBe('saved');
  expect(refused.insert).not.toHaveBeenCalled();
});
it('does not insert if native ownership or Clear refuses the claim', async () => {
  const input = setup();
  input.authority.claimAppDelivery.mockImplementationOnce(() => {
    throw new Error('Take was cleared');
  });
  await expect(settleAppTake(input)).rejects.toThrow('Take was cleared');
  expect(input.insert).not.toHaveBeenCalled();
});
