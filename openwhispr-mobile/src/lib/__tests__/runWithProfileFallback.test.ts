import { runWithProfileFallback } from '../runWithProfileFallback';
import type { ResolvedProfile } from '../dictationProfiles';
import type { DictationProcessingResult } from '../transcribeAndCleanup';
import type { TranscriptionRequest } from '@/types';

// Automatic fallback is shared by app and keyboard takes (OPEN-6 review: guarded keyboard dictation
// must fall back before admission, and an unclear failure must never resend).
const profile = {
  profileId: 'automatic',
  cleanupOptions: {},
  fallback: { localModel: 'parakeet-v3' },
} as unknown as ResolvedProfile;
const request = {
  audioUri: 'file:///take.m4a',
  provider: 'cloud',
  guardedTake: { takeId: 'take-1', attempt: 0, usageIdentity: null },
} as TranscriptionRequest & { guardedTake: NonNullable<TranscriptionRequest['guardedTake']> };
const ok = { text: 'hi', originalText: 'hi' } as DictationProcessingResult;
const offline = Object.assign(new Error('offline'), { code: 'PROVIDER_NETWORK_ERROR' });

function rig(disposition: string) {
  return {
    recordVerdict: jest.fn(),
    registerRetry: jest.fn(() => 1),
    bindProvider: jest.fn(),
    classifyCloud: jest.fn(() => disposition),
    classifyProvider: jest.fn(() => disposition),
  };
}

it.each(['pending', 'failure'])(
  'falls back to the local attempt when the first is %s',
  async (d) => {
    const authority = rig(d);
    const seen: number[] = [];
    const process = jest.fn().mockRejectedValueOnce(offline).mockResolvedValueOnce(ok);
    const out = await runWithProfileFallback({
      id: 'take-1',
      request,
      profile,
      authority,
      mayWrite: () => true,
      process,
      onFallbackAttempt: (n) => seen.push(n),
    });
    expect(out.ordinal).toBe(1);
    expect(seen).toEqual([1]);
    expect(authority.recordVerdict).toHaveBeenCalledWith('take-1', 0, { kind: 'failure' });
    expect(process.mock.calls[1][0]).toMatchObject({
      provider: 'local',
      localModel: 'parakeet-v3',
      guardedTake: { attempt: 1 },
    });
  },
);

it('never resends an upload the authority cannot classify as failed', async () => {
  const authority = rig('unclassified');
  const process = jest.fn().mockRejectedValue(offline);
  await expect(
    runWithProfileFallback({
      id: 'take-1',
      request,
      profile,
      authority,
      mayWrite: () => true,
      process,
    }),
  ).rejects.toBe(offline);
  expect(process).toHaveBeenCalledTimes(1);
  expect(authority.registerRetry).not.toHaveBeenCalled();
});
