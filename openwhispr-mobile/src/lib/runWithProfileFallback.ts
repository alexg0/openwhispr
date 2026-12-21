import type { DictationProcessingResult } from './transcribeAndCleanup';
import type { ResolvedProfile } from './dictationProfiles';
import { canFallBack, classifyFailure, fallbackReason } from './profileFallback';
import type { TakeAttemptProvider } from '../../modules/app-group-storage/src';
import type { TranscriptionRequest } from '@/types';

interface FallbackAuthority {
  recordVerdict(id: string, ordinal: number, verdict: { kind: 'failure' }): unknown;
  registerRetry(id: string): number;
  bindProvider(id: string, ordinal: number, provider: TakeAttemptProvider): void;
  classifyCloud(id: string, ordinal: number): string;
  classifyProvider(id: string, ordinal: number): string;
}

/**
 * Runs the take's first attempt and, under Automatic, a second local one when the first failed in
 * a way Offline can answer. The authority decides whether the first attempt may end: one that
 * started an upload and got no answer stays unclassified, so it is never resent.
 */
export async function runWithProfileFallback(input: {
  id: string;
  request: TranscriptionRequest & { guardedTake: NonNullable<TranscriptionRequest['guardedTake']> };
  profile: ResolvedProfile | undefined;
  authority: FallbackAuthority;
  mayWrite: () => boolean;
  process: (request: TranscriptionRequest) => Promise<DictationProcessingResult>;
  // Called as soon as the fallback attempt exists, so a failure inside it is judged on its own ordinal.
  onFallbackAttempt?: (ordinal: number) => void;
}): Promise<{ result: DictationProcessingResult; ordinal: number }> {
  const { id, request, authority } = input;
  const provider = request.provider;
  try {
    return { result: await input.process(request), ordinal: 0 };
  } catch (error) {
    const fallback = input.profile?.fallback;
    const kind = classifyFailure(error);
    if (!fallback?.localModel || provider === 'local' || !canFallBack(kind) || !input.mayWrite())
      throw error;
    const disposition =
      provider === 'cloud' ? authority.classifyCloud(id, 0) : authority.classifyProvider(id, 0);
    // 'pending' is an attempt that admitted nothing (a policy or network check failed first); the
    // authority accepts its failure only while no transfer exists, so a started upload stays put.
    if (disposition !== 'failure' && disposition !== 'pending') throw error;
    try {
      authority.recordVerdict(id, 0, { kind: 'failure' });
    } catch {
      throw error;
    }
    const ordinal = authority.registerRetry(id);
    authority.bindProvider(id, ordinal, 'local');
    input.onFallbackAttempt?.(ordinal);
    const result = await input.process({
      ...request,
      provider: 'local',
      inferenceRoute: undefined,
      localModel: fallback.localModel,
      guardedTake: { ...request.guardedTake, attempt: ordinal },
      speechFallbackReason: fallbackReason(kind),
    });
    return { result, ordinal };
  }
}
