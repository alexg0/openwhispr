import {
  findDictationProfile,
  isOfflineProfile,
  listDictationProfiles,
  type DictationProfile,
} from '@/lib/dictationProfiles';
import { snapshotNamedProfileJob } from '@/lib/inferenceRouting';
import { keptTakeAudioFor } from '@/lib/keptTakeAudio';
import { useConfigStore } from '@/store/useConfigStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import type { Transcript } from '@/types';

type Row = Pick<Transcript, 'id' | 'requestContext' | 'localOnly' | 'takeTracked' | 'audioUrl'>;

/**
 * The recording a "Try with…" reads: the unexpired copy the kept-audio index holds, which exists
 * only when Keep recent recordings kept it (for 7 days from the dictation). Only a Home
 * dictation is ever kept there, so the index entry is what says a row is one; a legacy row with
 * just its own audioUrl may equally be a note or meeting dictation, which this never offers.
 */
export function tryWithSourceAudio(row: Row): string | undefined {
  return keptTakeAudioFor(row.id)?.uri;
}

/**
 * Why this profile may not rerun this recording, or undefined when it may. The store refuses
 * with these words and Home lists only the profiles that pass, so the two cannot disagree.
 */
export function tryWithProfileIssue(
  row: Row,
  profile: DictationProfile | undefined,
): string | undefined {
  // Only a row that says it is an app recording is one; a row of unknown source is never offered,
  // since it may be a file or keyboard take whose audio was never meant to be kept.
  if (row.requestContext !== 'recording')
    return 'Try with another profile is available for app dictations only.';
  // Local Mode keeps every stage on this iPhone, and a profile's stages are remote or hybrid.
  if (useProcessingModeStore.getState().activeMode === 'private')
    return 'Try with another profile is unavailable in Local Mode.';
  if (!tryWithSourceAudio(row)) return 'This recording is no longer kept on this iPhone.';
  if (!profile) return 'That profile no longer exists.';
  let job: ReturnType<typeof snapshotNamedProfileJob>;
  try {
    job = snapshotNamedProfileJob(profile, true);
  } catch (error) {
    return error instanceof Error ? error.message : 'That profile is not set up.';
  }
  if (!job) return 'That profile uses your current settings; pick another.';
  // A take that stayed on this iPhone may only be rerun by a profile that stays on it.
  if (row.localOnly && !isOfflineProfile(job.profile))
    return 'This recording stays on this iPhone; try it with Offline.';
  return undefined;
}

/** The saved profiles that may run this recording now. */
export function eligibleTryWithProfiles(row: Row): DictationProfile[] {
  const stored = useConfigStore.getState().config?.dictationProfiles;
  return listDictationProfiles(stored).filter(
    (profile) =>
      profile.id !== 'custom' &&
      !tryWithProfileIssue(row, findDictationProfile(stored, profile.id)),
  );
}
