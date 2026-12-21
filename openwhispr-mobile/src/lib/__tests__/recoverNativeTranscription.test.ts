import { Buffer } from 'buffer';
import {
  recoverNativeTranscription as recover,
  recoveryTransferIds,
} from '../recoverNativeTranscription';
import type { TakeRecoveryAttempt } from '../../../modules/app-group-storage/src';

const cloud = (status: number, body: string) =>
  JSON.stringify({ status, body: Buffer.from(body).toString('base64') });
const recoverNativeTranscription = (
  id: string,
  attempt: TakeRecoveryAttempt,
  read: (id: string, ordinal: number, transfer: string) => string | null,
) => recover(id, attempt, read, () => 'needsProcessing');

it('recovers only the latest exact completion of each ordered Cloud unit after restart', () => {
  const attempt: TakeRecoveryAttempt = {
    ordinal: 1,
    provider: 'cloud',
    expectedUnits: ['chunk-0', 'chunk-1'],
    transfers: [
      { unit: 'chunk-0', transferId: 'first', completed: true, purpose: 'cloudTranscribe' },
      { unit: 'chunk-0', transferId: 'retry', completed: true, purpose: 'cloudTranscribe' },
      { unit: 'chunk-1', transferId: 'second', completed: true, purpose: 'cloudTranscribe' },
    ],
  };
  expect(recoveryTransferIds(attempt)).toEqual(['retry', 'second']);
  expect(recoveryTransferIds({ ...attempt, transfers: attempt.transfers.slice(0, 2) })).toBeNull();
  const completions: Record<string, string> = {
    first: cloud(503, '{"error":"Service unavailable"}'),
    retry: cloud(200, '{"text":"We met"}'),
    second: cloud(200, '{"text":"on Monday."}'),
  };
  const read = jest.fn(
    (_take: string, _ordinal: number, transfer: string) => completions[transfer],
  );
  expect(recoverNativeTranscription('take-42', attempt, read)).toEqual({
    text: 'We met on Monday.',
    originalText: 'We met on Monday.',
    fusedCleanup: false,
    cleanupApplied: false,
  });
  expect(read.mock.calls).toEqual([
    ['take-42', 1, 'retry'],
    ['take-42', 1, 'second'],
  ]);
});

it('retains both texts and reported stage times from a fused Cloud completion', () => {
  const attempt: TakeRecoveryAttempt = {
    ordinal: 0,
    provider: 'cloud',
    expectedUnits: ['whole'],
    transfers: [{ unit: 'whole', transferId: 'fused', completed: true, purpose: 'cloudFused' }],
  };
  const body = JSON.stringify({
    originalText: 'we met monday',
    text: 'We met Monday.',
    cleanupApplied: true,
    processingMs: 320,
    cleanupMs: 180,
  });
  expect(recoverNativeTranscription('take-42', attempt, () => cloud(200, body))).toEqual({
    text: 'We met Monday.',
    originalText: 'we met monday',
    fusedCleanup: true,
    cleanupApplied: true,
    processingMs: 320,
    cleanupMs: 180,
  });
  expect(
    recoverNativeTranscription('take-42', attempt, () =>
      cloud(200, '{"text":"We met Monday.","cleanupApplied":true}'),
    ),
  ).toBeNull();
});

it('preserves a whole Cloud transcription and its reported time', () => {
  const attempt: TakeRecoveryAttempt = {
    ordinal: 0,
    provider: 'cloud',
    expectedUnits: ['whole'],
    transfers: [
      { unit: 'whole', transferId: 'cloud', completed: true, purpose: 'cloudTranscribe' },
    ],
  };
  expect(
    recoverNativeTranscription('take-42', attempt, () =>
      cloud(200, JSON.stringify({ transcript: 'Hello,\nworld.', processing_ms: 420 })),
    ),
  ).toEqual({
    text: 'Hello,\nworld.',
    originalText: 'Hello,\nworld.',
    fusedCleanup: false,
    cleanupApplied: false,
    processingMs: 420,
  });
});

it('recovers a successful whole-file own-key provider completion', () => {
  const attempt: TakeRecoveryAttempt = {
    ordinal: 0,
    provider: 'byok',
    expectedUnits: ['whole'],
    transfers: [
      { unit: 'whole', transferId: 'provider', completed: true, purpose: 'providerTranscribe' },
    ],
  };
  const completion = JSON.stringify({
    version: 1,
    status: 200,
    body: '{"text":"Good morning.","duration":4.5}',
  });
  expect(
    recover(
      'take-43',
      attempt,
      () => completion,
      () => 'unclassified',
    ),
  ).toBeNull();
  expect(recoverNativeTranscription('take-43', attempt, () => completion)).toEqual({
    text: 'Good morning.',
    originalText: 'Good morning.',
    fusedCleanup: false,
    cleanupApplied: false,
    duration: 4.5,
  });
  const providerResponse = (status: number) =>
    JSON.stringify({ version: 1, status, body: '{"text":"Good morning."}' });
  expect(recoverNativeTranscription('take-43', attempt, () => providerResponse(201))?.text).toBe(
    'Good morning.',
  );
  for (const status of [204, 205, 401]) {
    expect(
      recoverNativeTranscription('take-43', attempt, () => providerResponse(status)),
    ).toBeNull();
  }
});

it('leaves unknown or incomplete transfers unresolved instead of guessing their processing stage', () => {
  const attempt: TakeRecoveryAttempt = {
    ordinal: 0,
    provider: 'cloud',
    expectedUnits: ['whole'],
    transfers: [{ unit: 'whole', transferId: 'whole', completed: true }],
  };
  expect(
    recoverNativeTranscription('take-42', attempt, () => cloud(200, '{"text":"hello"}')),
  ).toBeNull();
  attempt.transfers[0].purpose = 'cloudTranscribe';
  attempt.transfers[0].completed = false;
  expect(
    recoverNativeTranscription('take-42', attempt, () => cloud(200, '{"text":"hello"}')),
  ).toBeNull();
  attempt.transfers[0].completed = true;
  expect(
    recoverNativeTranscription('take-42', attempt, () => cloud(503, '{"error":"busy"}')),
  ).toBeNull();
});
