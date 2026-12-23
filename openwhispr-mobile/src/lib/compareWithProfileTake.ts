import type { TranscriptionJobRoute } from '@/lib/inferenceRouting';
import type { LocalModelKey } from '@/lib/localModelCatalog';
import type { ResolvedProfile } from '@/lib/dictationProfiles';
import { decodeNativeTakeContext, encodeNativeAppContext } from '@/lib/nativeKeyboardContext';
import { processNativeAppTake } from '@/lib/processNativeAppTake';
import type { Transcript, TranscriptionRequest } from '@/types';
import type {
  DictationProcessingLifecycle,
  DictationProcessingResult,
} from '@/lib/transcribeAndCleanup';

export const COMPARISON_JOB_SEPARATOR = '-compare-';

type Processed = Parameters<typeof processNativeAppTake>[0];

export interface ComparisonProfileJob extends TranscriptionJobRoute {
  profile?: ResolvedProfile;
  localModel?: LocalModelKey | null;
  cleanupEnabled?: boolean;
}

/**
 * The ids of unfinished comparisons of one recording, from the native owner's live takes. A
 * comparison whose answer is already in History stays live only until its release finishes, and
 * never holds up the next one.
 */
export function unfinishedComparisons(
  liveTakeIds: readonly string[],
  sourceKey: string,
  isSettled: (id: string) => boolean,
): string[] {
  const prefix = `${sourceKey}${COMPARISON_JOB_SEPARATOR}`;
  return liveTakeIds.filter((id) => id.startsWith(prefix) && !isSettled(id));
}

/**
 * "Try with…" on a kept recording as a take of its own under the native owner. The comparison has
 * its own take id, attempt and delivery record, so a restart recovers its answer as a separate row,
 * an unconfirmed upload is never sent twice, and nothing can replace the recording it compares.
 * It never asks the owner to keep audio: the copy it compares keeps the expiry it was kept with, and the comparison itself keeps nothing.
 */
export async function compareWithProfileTake(input: {
  row: Transcript;
  sourceAudio: string;
  job: ComparisonProfileJob;
  language: string | null;
  identity: { userId: string; isAnonymous: boolean } | null;
  authority: Processed['authority'] & {
    createWithContext(id: string, context: string): number;
    cancel(id: string): void;
    readContext(id: string): string | null;
  };
  /** True while the compared recording is still in History for the account that compares it. */
  sourceIsPresent: () => boolean;
  /** `lifecycle.shouldCancel` and `lifecycle.sourceGone` turn true once the recording is deleted. */
  process: (
    request: TranscriptionRequest,
    lifecycle: DictationProcessingLifecycle,
  ) => Promise<DictationProcessingResult>;
  saveWinner: Processed['saveWinner'];
  onFailed: Processed['onFailed'];
  now?: number;
}): Promise<{ id: string; outcome: 'waiting' | 'saved' | 'delivered' | 'silent' }> {
  const { row, authority, job } = input;
  const now = input.now ?? Date.now();
  const id = `${row.jobId ?? row.id}${COMPARISON_JOB_SEPARATOR}${now}`;
  const { profile, localModel, cleanupEnabled, ...route } = job;
  const raw = encodeNativeAppContext({
    route,
    language: input.language,
    localModel: localModel ?? null,
    cleanupEnabled: cleanupEnabled !== false,
    ...(profile ? { profile } : {}),
    usageIdentity: input.identity,
  });
  const context = decodeNativeTakeContext(raw);
  authority.createWithContext(id, raw);
  // A comparison that stops before it sends leaves no live placeholder behind, so it never holds
  // up the next comparison, and its copy of the recording, if one exists, is erased with the rest.
  const abandon = (): never => {
    try {
      authority.cancel(id);
    } catch {
      // The owner already refuses a cancelled or unknown take; nothing else can use it.
    }
    throw new Error('The recording was deleted before the comparison could start.');
  };
  const mayWrite = (): boolean => {
    if (!input.sourceIsPresent()) return false;
    try {
      return !!authority.readContext(id);
    } catch {
      return false;
    }
  };
  if (!mayWrite()) abandon();
  const outcome = await processNativeAppTake({
    id,
    context,
    fileUri: input.sourceAudio,
    fileName: row.audioFileName,
    mimeType: row.audioMimeType,
    authority,
    analyze: async () => null,
    // The recording can be deleted while its copy is made, so the first send checks again.
    process: async (request) => {
      if (!mayWrite()) abandon();
      return input.process(request, {
        shouldCancel: () => !mayWrite(),
        sourceGone: () => !mayWrite(),
      });
    },
    saveWinner: input.saveWinner,
    onFailed: input.onFailed,
    isCurrent: mayWrite,
    mayWrite,
    delivery: 'insert',
    insert: () => undefined,
    preserveSource: true,
    rowOverrides: {
      createdAt: now,
      ...(row.spokenDurationMs !== undefined ? { spokenDurationMs: row.spokenDurationMs } : {}),
    },
  });
  return { id, outcome };
}
