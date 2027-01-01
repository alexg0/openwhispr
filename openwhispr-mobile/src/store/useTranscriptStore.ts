import { isProviderJobActive, withActiveProviderJob } from '@/lib/providerJobActivity';
import {
  eraseKeptTakeAudio,
  keepsSuccessfulAudio,
  keepTakeAudio,
  keptAudioEpoch,
  keptTakeAudioFor,
  listKeptTakeAudio,
  sweepKeptTakeAudio,
} from '../lib/keptTakeAudio';
import { APP_GROUP_KEYS, AppGroupStorage } from '../../modules/app-group-storage/src';
import { create } from 'zustand';
import { Platform } from 'react-native';
import { erasePendingVerifiedAudio } from '@/lib/erasePendingVerifiedAudio';
import { eraseVerifiedDirectOutbox } from '@/lib/eraseVerifiedDirectOutbox';
import { keepWinnerAudio } from '@/lib/keepWinnerAudio';
import { tryWithProfileIssue } from '@/lib/tryWithProfiles';
import { releaseWinnerAudio as releaseVerifiedWinnerAudio } from '@/lib/releaseWinnerAudio';
import {
  listPendingProviderRecoveryJobs,
  clearKeyboardProviderRecovery,
} from '@/lib/keyboardInferenceRoute';
import { AudioTools } from '../../modules/audio-tools/src';
import { transcribeAndCleanup, finishRecoveredTranscription } from '@/lib/transcribeAndCleanup';
import { applyStyleRuleToRequest } from '@/lib/keyboardStyleRules';
import { readKeyboardStyleRuleSnapshot, readKeyboardToneSnapshot } from '@/lib/keyboardToneSync';
import { settleRecoveredTake } from '@/lib/settleRecoveredTake';
import { saveHistoryWinner } from '@/lib/historyWinner';
import { retryNativeKeyboardTake } from '@/lib/retryNativeKeyboardTake';
import { compareWithProfileTake, unfinishedComparisons } from '@/lib/compareWithProfileTake';
import { decodeNativeTakeContext } from '@/lib/nativeKeyboardContext';
import {
  getPreferredTranscriptionLanguage,
  getUploadAndMeetingLanguage,
} from '@/lib/transcriptionLanguage';
import { toFriendlyTranscriptionErrorMessage } from '@/lib/transcriptionErrors';
import {
  deleteManagedTranscriptAudio,
  garbageCollectTranscriptAudio,
  isManagedTranscriptAudioUri,
  isWavAudioFile,
  retainTranscriptAudio,
  RETAINED_AUDIO_MAX_AGE_MS,
  transcriptAudioExists,
} from '@/lib/transcriptAudio';
import { useHandoffStore } from '@/store/useHandoffStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import {
  snapshotNamedProfileJob,
  snapshotTextInference,
  snapshotTranscriptionJob,
} from '@/lib/inferenceRouting';
import { findDictationProfile, isOfflineProfile } from '@/lib/dictationProfiles';
import { useConfigStore } from '@/store/useConfigStore';
import { logTranscriptionCompleted } from '@/lib/appsflyer';
import { normalizeSpokenDurationMs } from '@/lib/dictationStats';
import { getErrorMessage } from '@/lib/utils';
import type { KeyboardTone, Transcript, TranscriptionProvider } from '../types';
import type { RemoteTranscription } from '../data/remote/transcriptionsApi';
import { StorageService } from '../services/storage/StorageService';

// Tracks an in-flight account-switch transcript wipe/re-adoption so outbox drains wait for it.
let activeAccountReconcile: Promise<void> | null = null;

export function registerPendingTranscriptReconcile(promise: Promise<void>): void {
  const settled = promise.catch(() => undefined);
  const next = (activeAccountReconcile ?? Promise.resolve()).then(() => settled);
  activeAccountReconcile = next;
  next.then(() => {
    if (activeAccountReconcile === next) activeAccountReconcile = null;
  });
}

export function getPendingTranscriptReconcile(): Promise<void> | null {
  return activeAccountReconcile;
}

export type TranscriptionSyncAck = {
  localId: string;
  cloudId: string;
  clientTranscriptionId: string;
  syncedAt: number;
};

export type AddTranscriptInput = Omit<Transcript, 'id' | 'createdAt' | 'updatedAt'> & {
  id?: string;
  /** When it was dictated, for one the keyboard finished while the app was away; else now. */
  createdAt?: number;
};

export type FailedTranscriptInput = {
  id?: string;
  takeTracked?: boolean;
  audioUrl: string;
  audioFileName?: string;
  audioMimeType?: string;
  duration?: number;
  spokenDurationMs?: number;
  provider: TranscriptionProvider;
  localOnly?: boolean;
  inferenceRoute?: Transcript['inferenceRoute'];
  cleanupRoute?: Transcript['cleanupRoute'];
  cleanupUnavailable?: string;
  requestContext?: Transcript['requestContext'];
  keyboardTone?: KeyboardTone;
  keyboardStyleRule?: Transcript['keyboardStyleRule'];
  // The translation target the dictation was recorded with, so a retry translates it too.
  translationTarget?: string;
  jobId?: string;
  clientTranscriptionId?: string;
  errorMessage: string;
  createdAt?: number;
};

interface TranscriptState {
  transcripts: Transcript[];
  currentTranscript: Transcript | null;
  isLoading: boolean;
  // True once the stored history has been read. Every write persists the whole
  // list, so a write before the first read would replace history with one row.
  isLoaded: boolean;
  error: string | null;
  /** Set while a deleted or expired recording's kept copy could not be erased; Home shows it. */
  erasureNotice: string | null;

  loadTranscripts: () => Promise<void>;
  saveTakeWinner: (takeId: string) => Promise<boolean>;
  addTranscript: (transcript: AddTranscriptInput, mayWrite?: () => boolean) => Promise<void>;
  addFailedTranscript: (
    transcript: FailedTranscriptInput,
    options?: { mayWrite?: () => boolean; keepSourceAudio?: boolean },
  ) => Promise<void>;
  retryTranscript: (id: string, options?: { profileId?: string }) => Promise<Transcript>;
  updateTranscript: (id: string, updates: Partial<Transcript>) => Promise<void>;
  deleteTranscript: (id: string) => Promise<void>;
  setCurrentTranscript: (transcript: Transcript | null) => void;
  clearTranscripts: (options?: { deleteFromCloud?: boolean }) => Promise<void>;
  getHistoryEpoch: () => number;
  getAccountSwitchEpoch: () => number;
  getUnsyncedTranscripts: () => Promise<Transcript[]>;
  applySyncedTranscriptions: (
    remoteItems: RemoteTranscription[],
    expectedEpoch?: number,
  ) => Promise<boolean>;
  markTranscriptionsSynced: (
    acks: TranscriptionSyncAck[],
    expectedAccountSwitchEpoch?: number,
  ) => Promise<void>;
  markTranscriptionsRejected: (
    localIds: string[],
    expectedAccountSwitchEpoch?: number,
  ) => Promise<void>;
  dropCloudIdsForAccountLink: () => Promise<void>;
  resetForAccountSwitch: () => Promise<void>;
}

export function createTranscriptId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const normalizeTranscript = (transcript: Transcript): Transcript => ({
  ...transcript,
  status: transcript.status ?? 'completed',
  retryCount: transcript.retryCount ?? 0,
});

const KEPT_COPY_NOTICE =
  'A kept recording could not be erased yet. It stays on this iPhone and is tried again on the next start.';
const RECORDING_ERASURE_NOTICE =
  'A recording could not be removed or confirmed erased yet. Delete it again if it is still listed. A removal from another device is tried again at the next sync, and an erasure still pending at the next start.';

// The verified erasure refuses what it cannot prove, and a refusal or a thrown error means a copy
// may remain. The result is kept so the notice stays until a later pass confirms, and every pass
// (History load, delete, clear, account switch) retries it.
let recordingErasureOpen = false;
// Rows a delete or sync tombstone could not remove yet. The unlink sweep cannot see such a live take,
// so an empty sweep must not clear their notice; an id leaves only once History has stored the
// removal, which the next pull replays for a tombstone and a second Delete repeats.
const refusedTombstoneIds = new Set<string>();
// Removal is owned by the native take authority, not by a record of this store: a row is dropped
// only after the owner has cancelled its take (or, for a legacy row with no take of its own, dropped
// its ids), so admission, retry and recovery refuse the removed take whatever this process does next.
// A refusal keeps the row: a manual Delete reports it and is repeated by the person, and a sync
// pull that met it is replayed because its cursor is not advanced.
function removeTakeOwner(row: { id: string; jobId?: string; takeTracked?: boolean }): boolean {
  const authority = AppGroupStorage.takeAuthority;
  try {
    try {
      authority.cancel(row.id);
    } catch (error) {
      if (row.takeTracked && authority.listLive().includes(row.id)) throw error;
    }
    if (!row.takeTracked) {
      authority.dropLegacy([row.id, row.jobId].filter((id): id is string => !!id));
    }
    return true;
  } catch (error) {
    if (__DEV__) console.warn('[transcripts] could not remove the take:', error);
    return false;
  }
}
async function eraseRecordingsConfirmed(): Promise<boolean> {
  let confirmed: boolean;
  try {
    confirmed = (await erasePendingVerifiedAudio()).length === 0;
  } catch (error) {
    if (__DEV__) console.warn('[transcripts] could not erase covered audio:', error);
    confirmed = false;
  }
  recordingErasureOpen = !confirmed;
  return confirmed;
}
function erasureNoticeFor(keptCopyErased: boolean): string | null {
  if (!keptCopyErased) return KEPT_COPY_NOTICE;
  return recordingErasureOpen || refusedTombstoneIds.size > 0 ? RECORDING_ERASURE_NOTICE : null;
}

// A kept copy one recording could not erase stays announced until a full sweep confirms it: another
// recording's refusal, retry or unconfirmed erasure only changes the recording notice around it.
function keepingKeptCopyWarning(current: string | null, next: string | null): string | null {
  return current === KEPT_COPY_NOTICE ? current : next;
}

const RETRY_JOB_ID = /^(.+)-retry-\d+$/;
// A "Try with…" comparison has its own durable identity. The uploader keeps its response across a
// restart, and under the Retry identity that response would replace the row it was compared against.
const COMPARISON_JOB_ID = /^(.+)-compare-\d+$/;

// A comparison whose recording is gone is cancelled and its unfinished row leaves persisted
// History first, since the verified erasure refuses a copy that a History row still names. One
// already saved as a completed row stays with its live take: cancelling that take would drop the
// saved result at the next load.
function comparisonsOf(
  keys: readonly string[],
  rows: readonly Transcript[],
  liveIds: readonly string[],
): { takeIds: string[]; rows: Transcript[] } {
  const belongs = (id: string | undefined): boolean =>
    !!id && keys.some((key) => id.startsWith(`${key}-compare-`) && COMPARISON_JOB_ID.test(id));
  return {
    takeIds: liveIds.filter(
      (id) =>
        belongs(id) &&
        !rows.some((row) => row.status === 'completed' && (row.id === id || row.jobId === id)),
    ),
    rows: rows.filter(
      (row) => row.status !== 'completed' && (belongs(row.id) || belongs(row.jobId)),
    ),
  };
}
// The target a keyboard job was recorded with. Lazy: keyboardTranslationSync reaches back into the
// stores this one is loaded beside.
function keyboardTranslationTargetFor(jobId: string): string | undefined {
  const { readKeyboardTranslationSnapshot } =
    require('@/lib/keyboardTranslationSync') as typeof import('@/lib/keyboardTranslationSync');
  return readKeyboardTranslationSnapshot(jobId) ?? undefined;
}

// Lazy: keyboardDirectOutbox imports useTranscriptStore at module load time.
function clearDirectOutbox(): Promise<void> {
  const { clearKeyboardDirectOutbox } =
    require('@/lib/keyboardDirectOutbox') as typeof import('@/lib/keyboardDirectOutbox');
  return clearKeyboardDirectOutbox();
}

// Lazy: sync modules import useTranscriptStore; keep the store decoupled from SQLite/sync startup.
function requestTranscriptionSync(): void {
  try {
    const { requestSync } = require('@/sync/syncEngine') as typeof import('@/sync/syncEngine');
    void requestSync('after-write');
  } catch {
    // Sync engine unavailable in isolated store tests.
  }
}

function loadTranscriptionDeleteQueue(): typeof import('@/sync/transcriptionDeleteQueue') | null {
  try {
    return require('@/sync/transcriptionDeleteQueue') as typeof import('@/sync/transcriptionDeleteQueue');
  } catch {
    return null;
  }
}

function queueCloudTranscriptionDeletes(cloudIds: string[]): void {
  if (cloudIds.length === 0) return;
  const queue = loadTranscriptionDeleteQueue();
  if (!queue) return;
  try {
    if (typeof queue.queueTranscriptionDeletes === 'function') {
      queue.queueTranscriptionDeletes(cloudIds);
    } else {
      for (const cloudId of cloudIds) {
        queue.queueTranscriptionDelete(cloudId);
      }
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('[transcripts] failed to queue cloud transcription deletes:', error);
    }
  }
}

function queueCloudTranscriptionDelete(cloudId: string): void {
  if (!cloudId) return;
  queueCloudTranscriptionDeletes([cloudId]);
}

function getPendingDeleteCloudIds(): Set<string> {
  const queue = loadTranscriptionDeleteQueue();
  if (!queue) return new Set();
  try {
    return new Set(queue.getPendingTranscriptionDeletes().map((entry) => entry.cloudId));
  } catch {
    return new Set();
  }
}

function clearTranscriptionsPullCursor(): void {
  try {
    const { notesRepository } = require('@/data') as typeof import('@/data');
    const { TRANSCRIPTIONS_CURSOR_KEY } =
      require('@/sync/pullCursors') as typeof import('@/sync/pullCursors');
    notesRepository.clearSyncState(TRANSCRIPTIONS_CURSOR_KEY);
  } catch {
    // Sync storage unavailable in isolated store tests.
  }
}

function normalizeSyncedProvider(provider: string | null): TranscriptionProvider {
  if (provider === 'local' || provider?.startsWith('local-')) return 'local';
  if (provider === 'byok') return 'byok';
  return 'cloud';
}

function normalizeSyncedRequestContext(
  source: string | null | undefined,
): Transcript['requestContext'] {
  if (source === 'file' || source === 'upload') return 'file';
  if (source === 'keyboard') return 'keyboard';
  return undefined;
}

function parseTimestampMs(iso: string | null | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Bumped on clearTranscripts() and resetForAccountSwitch() so any pull page
// captured before the wipe is discarded rather than repopulating cleared state.
let historyEpoch = 0;
// Bumped only on resetForAccountSwitch() so an in-flight push ack that lands
// during sign-out or account switch does not mistake the cleared state for a
// user delete and queue permanent cloud deletes.
let accountSwitchEpoch = 0;

// True when recovery entries could not be listed or removed, so Clear cannot claim a full erase.
function clearIdleKeyboardRecovery(audioToDelete: Set<string>): boolean {
  let incomplete = false;
  // Only treat keyboard_recording_job_id as live while a handoff or capture is active;
  // a finished handoff leaves the id behind until the keyboard consumes or relaunches.
  const handoffActive =
    useHandoffStore.getState().isActive ||
    AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_ACTIVE) === '1';
  const activeKeyboardJobId = handoffActive
    ? AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_JOB_ID)
    : null;

  // Drop idle provider recovery entries so an interrupted dictation isn't restored on next load.
  try {
    for (const job of listPendingProviderRecoveryJobs()) {
      if (job.jobId === activeKeyboardJobId || isProviderJobActive(job.jobId)) continue;
      // On iOS provider audio is never proved for deletion here, so its recovery record
      // stays with it and Clear reports the erasure as incomplete.
      if (Platform.OS === 'ios' && job.audioUri) {
        incomplete = true;
        continue;
      }
      clearKeyboardProviderRecovery(job.jobId);
      if (job.audioUri && !activeRetryAudioUris.has(job.audioUri)) {
        audioToDelete.add(job.audioUri);
      }
    }
  } catch (cleanupError) {
    incomplete = true;
    if (__DEV__) {
      console.warn('[transcripts] failed to clear provider recovery:', cleanupError);
    }
  }

  // Drop any idle orphaned Cloud raw transcript so orphanPoll won't re-insert it.
  const orphanJobId = AppGroupStorage.getItem(
    APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID,
  );
  if (Platform.OS !== 'ios' && (!activeKeyboardJobId || orphanJobId !== activeKeyboardJobId)) {
    AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT);
    AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID);
    AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID);
  }
  return incomplete;
}

// On iOS a recording is deleted only through the fence-bound ownership proof (releaseWinnerAudio,
// erasePendingVerifiedAudio): another record may still name the same file, which a path delete cannot see.
function deleteAudioBestEffort(uri: string | undefined, message: string): Promise<void> {
  if (Platform.OS === 'ios') return Promise.resolve();
  return deleteManagedTranscriptAudio(uri).catch((cleanupError) => {
    if (__DEV__) {
      console.warn(`[transcripts] ${message}:`, cleanupError);
    }
  });
}

// Audio files actively being transcoded or uploaded by retryTranscript(), so
// clearTranscripts() doesn't unlink them mid-flight; the retry cleans up when it settles.
const activeRetryAudioUris = new Map<string, number>();

function retainActiveRetryAudio(uri: string): void {
  activeRetryAudioUris.set(uri, (activeRetryAudioUris.get(uri) ?? 0) + 1);
}

// Audio a settled retry no longer needs but another read of the same file may. The file goes when
// the last read lets go, since an earlier one finishing must not unlink what a second still reads.
const audioToEraseAtLastRelease = new Set<string>();

function eraseWhenUnused(uri: string | undefined): void {
  if (uri) audioToEraseAtLastRelease.add(uri);
}

async function releaseActiveRetryAudio(uri: string): Promise<void> {
  const next = (activeRetryAudioUris.get(uri) ?? 0) - 1;
  if (next > 0) {
    activeRetryAudioUris.set(uri, next);
    return;
  }
  activeRetryAudioUris.delete(uri);
  if (audioToEraseAtLastRelease.delete(uri)) {
    await deleteAudioBestEffort(uri, 'failed to release retained audio');
  }
}

// A raw transcript recovered after an interruption skips the steps that ran after it, translation
// included, so the row says the text wasn't translated either.
function recoveredRawWarning(translationTarget: string | undefined): string {
  return translationTarget
    ? 'Recovered the raw transcript after an interruption. Cleanup and translation were not repeated.'
    : 'Recovered the raw transcript after an interruption. Cleanup was not repeated.';
}

// Shared so a write that has to wait for history and the app's own startup load
// read storage once.
let inFlightLoad: Promise<void> | null = null;
// History reads and the storage step of each write run one at a time, so a reload
// can't collect audio a write is about to point at or replace a list it just saved.
let historyQueue: Promise<unknown> = Promise.resolve();
function exclusive<T>(operation: () => Promise<T>): Promise<T> {
  const run = historyQueue.then(operation, operation);
  historyQueue = run.catch(() => undefined);
  return run;
}

export const useTranscriptStore = create<TranscriptState>((set, get) => {
  const ensureLoaded = async (): Promise<void> => {
    if (!get().isLoaded) await get().loadTranscripts();
    if (!get().isLoaded) throw new Error('Transcript history is unavailable. Try again.');
  };

  const keepSettledWinnerAudio = (id: string): Promise<void> => {
    const accountKey = currentAccountKey();
    return keepWinnerAudio(id, { mayKeep: () => mayReadTake(id, accountKey) });
  };

  const releaseWinnerAudio = async (id: string): Promise<void> => {
    try {
      const winner = AppGroupStorage.takeAuthority.readWinner(id);
      if (!winner || (!winner.historyAcknowledged && !winner.silent)) return;
      if (!winner.silent) await keepSettledWinnerAudio(id);
      await releaseVerifiedWinnerAudio(AppGroupStorage.takeAuthority, id, winner.version);
    } catch (error) {
      if (__DEV__) console.warn('[transcripts] could not release retained take audio:', error);
    }
  };

  let recoveryCandidates: { id: string; ordinal: number }[] = [];
  const recovering = new Set<string>();

  const currentAccountKey = (): string | null => {
    const auth = require('@/store/useAuthStore').useAuthStore.getState();
    if (!auth.isInitialized) return null;
    return JSON.stringify(auth.user ? [auth.user.id, auth.user.isAnonymous] : null);
  };

  const mayReadTake = (id: string, accountKey = currentAccountKey()): boolean => {
    try {
      const auth = require('@/store/useAuthStore').useAuthStore.getState();
      if (!auth.isInitialized || accountKey === null || currentAccountKey() !== accountKey)
        return false;
      if (AppGroupStorage.takeAuthority.isLegacyUnattributed?.(id)) return true;
      const raw = AppGroupStorage.takeAuthority.readContext(id);
      if (!raw) return false;
      const captured = decodeNativeTakeContext(raw).usageIdentity;
      const current = auth.user
        ? { userId: auth.user.id, isAnonymous: auth.user.isAnonymous }
        : null;
      return captured?.userId === current?.userId && captured?.isAnonymous === current?.isAnonymous;
    } catch {
      return false;
    }
  };

  const readHistory = async (): Promise<void> => {
    recoveryCandidates = [];
    set({ isLoading: true, error: null });
    try {
      const accountKey = currentAccountKey();
      const now = Date.now();
      const stored = await StorageService.getTranscripts();
      const guarded = stored.filter(
        (row) => row.takeTracked || row.takeWinnerVersion !== undefined,
      );
      const pendingJobs = listPendingProviderRecoveryJobs();
      let live: Set<string> | null = null;
      let blocked = new Set<string>();
      if (Platform.OS === 'ios') {
        try {
          const legacyIds = stored
            .filter((row) => !row.takeTracked && row.takeWinnerVersion === undefined)
            .flatMap((row) => [row.id, row.jobId].filter((id): id is string => !!id));
          blocked = new Set(AppGroupStorage.takeAuthority.listBlocked(legacyIds));
          for (const id of AppGroupStorage.takeAuthority.listLegacyRecoveryIDs?.() ?? []) {
            if (stored.some((row) => row.id === id || row.jobId === id)) continue;
            try {
              AppGroupStorage.takeAuthority.migrateLegacyHandoffWinner?.(id);
            } catch {
              // A conflicting or incomplete source stays in its original storage.
            }
          }
          live = new Set(AppGroupStorage.takeAuthority.listLive());
        } catch (error) {
          if (stored.length || pendingJobs.length) throw error;
        }
      }
      const covered = new Set([
        ...blocked,
        ...guarded
          .filter((row) => !live?.has(row.id))
          .flatMap((row) => [row.id, row.jobId].filter((id): id is string => !!id)),
      ]);
      const loaded = stored
        .filter(
          (row) =>
            !covered.has(row.id) &&
            (!row.jobId || !covered.has(row.jobId)) &&
            ((!row.takeTracked && row.takeWinnerVersion === undefined) || live?.has(row.id)),
        )
        .map(normalizeTranscript);
      let hasUnsettledTake = Platform.OS === 'ios' && live === null;
      const recoveredNativeIds = new Set<string>();
      let removedSilentTake = false;
      const activeKeyboardJobId = AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_JOB_ID);
      for (const id of live ?? []) {
        try {
          const comparedKey = COMPARISON_JOB_ID.exec(id)?.[1];
          if (
            comparedKey &&
            mayReadTake(id, accountKey) &&
            !loaded.some((row) => row.id === comparedKey || row.jobId === comparedKey) &&
            !loaded.some((row) => (row.id === id || row.jobId === id) && row.status === 'completed')
          ) {
            // The recording this compared is gone from History and the comparison never became a
            // completed row of its own: its answer is not published, and cancelling hands the
            // take's copy to the owner's erasure. A failed comparison row is not a result, so it
            // cannot carry a recovery past the source's deletion; a completed one stays.
            AppGroupStorage.takeAuthority.cancel(id);
            for (let at = loaded.length - 1; at >= 0; at -= 1) {
              if (loaded[at].id === id || loaded[at].jobId === id) {
                loaded.splice(at, 1);
                removedSilentTake = true;
              }
            }
            continue;
          }
          if (!mayReadTake(id, accountKey)) {
            hasUnsettledTake = true;
            continue;
          }
          const handoffOwnsTake =
            id === activeKeyboardJobId &&
            (useHandoffStore.getState().isActive ||
              AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_ACTIVE) === '1');
          const attempts =
            !handoffOwnsTake && !isProviderJobActive(id)
              ? AppGroupStorage.takeAuthority.listRecoveryAttempts(id)
              : [];
          let winner = AppGroupStorage.takeAuthority.readWinner(id);
          if (!winner) {
            for (const attempt of attempts) {
              const disposition =
                attempt.provider === 'cloud'
                  ? AppGroupStorage.takeAuthority.classifyCloud(id, attempt.ordinal)
                  : attempt.provider === 'byok'
                    ? AppGroupStorage.takeAuthority.classifyProvider(id, attempt.ordinal)
                    : 'pending';
              if (disposition === 'needsProcessing') {
                recoveryCandidates.push({ id, ordinal: attempt.ordinal });
              }
              if (disposition === 'pending' && attempt.provider) {
                try {
                  AppGroupStorage.takeAuthority.abandonInterruptedAttempt(id, attempt.ordinal);
                  winner = AppGroupStorage.takeAuthority.readWinner(id);
                  if (winner) break;
                } catch {
                  // A transfer still in flight, or an unconfirmed authority, keeps its place.
                }
              }
              if (disposition === 'failure' || disposition === 'silence') {
                AppGroupStorage.takeAuthority.recordVerdict(id, attempt.ordinal, {
                  kind: disposition,
                });
                winner = AppGroupStorage.takeAuthority.readWinner(id);
                if (winner) break;
              }
            }
          }
          if (!winner) {
            hasUnsettledTake = true;
            if (
              !loaded.some((row) => row.id === id) &&
              !handoffOwnsTake &&
              !isProviderJobActive(id)
            ) {
              const rawContext = AppGroupStorage.takeAuthority.readContext(id);
              const audioUrl = AppGroupStorage.takeAuthority.readAudio(id);
              const startedAt = Number(id.split('-')[0]);
              if (
                attempts.some((attempt) => attempt.provider) &&
                rawContext &&
                audioUrl &&
                Number.isFinite(startedAt) &&
                startedAt > 0
              ) {
                const context = decodeNativeTakeContext(rawContext);
                loaded.push({
                  id,
                  jobId: id,
                  takeTracked: true,
                  text: '',
                  status: 'failed',
                  createdAt: startedAt,
                  updatedAt: startedAt,
                  audioUrl,
                  provider: context.route.provider,
                  inferenceRoute: context.route.inferenceRoute,
                  cleanupRoute: context.route.cleanupRoute,
                  cleanupUnavailable: context.route.cleanupUnavailable,
                  requestContext:
                    context.source === 'upload'
                      ? 'file'
                      : context.source === 'app'
                        ? 'recording'
                        : 'keyboard',
                  keyboardTone: context.source === 'keyboard' ? context.tone : undefined,
                  translationTarget:
                    context.source === 'keyboard'
                      ? (context.translationTarget ?? undefined)
                      : undefined,
                  errorMessage:
                    'This recording is waiting for its earlier attempt. Retry is available.',
                  retryCount: 0,
                });
                recoveredNativeIds.add(id);
              }
            }
          } else if (winner.silent) {
            const index = loaded.findIndex(
              (row) => row.id === id && row.takeTracked && row.status === 'failed',
            );
            if (index >= 0) {
              loaded.splice(index, 1);
              removedSilentTake = true;
            }
          } else if (!winner.historyAcknowledged) {
            const recovered = await saveHistoryWinner(
              AppGroupStorage.takeAuthority,
              id,
              loaded,
              () => mayReadTake(id, accountKey),
            );
            if (recovered) loaded.splice(0, loaded.length, ...recovered);
          }
          if (winner && mayReadTake(id, accountKey)) await releaseWinnerAudio(id);
        } catch {
          hasUnsettledTake = true;
        }
      }
      const recoveredJobIds: string[] = [];
      for (const job of pendingJobs) {
        const comparedKey = COMPARISON_JOB_ID.exec(job.jobId)?.[1];
        if (comparedKey && !covered.has(job.jobId) && job.route && !job.error) {
          // An interrupted comparison leaves the compared row as it was, and its audio is not the
          // job's to adopt; only a returned response becomes a row of its own.
          // A response whose recording was deleted meanwhile is not published.
          if (
            job.result &&
            loaded.some((row) => row.id === comparedKey || row.jobId === comparedKey) &&
            !loaded.some((row) => row.id === job.jobId || row.jobId === job.jobId)
          ) {
            loaded.push({
              ...job.route,
              id: job.jobId,
              jobId: job.jobId,
              text: job.result.text,
              originalText: job.result.text,
              createdAt: now,
              updatedAt: now,
              requestContext: job.requestContext,
              status: 'completed',
              cleanupWarning: recoveredRawWarning(undefined),
              retryCount: 0,
            });
          }
          recoveredJobIds.push(job.jobId);
          continue;
        }
        const owner = RETRY_JOB_ID.exec(job.jobId)?.[1] ?? job.jobId;
        if (covered.has(job.jobId) || covered.has(owner) || live?.has(owner)) continue;
        // The keyboard handoff owns insertion and cleanup for its active job.
        if (
          job.jobId === activeKeyboardJobId ||
          isProviderJobActive(job.jobId) ||
          job.error ||
          !job.route
        )
          continue;
        // A retry saves its recovery entry as `<job id>-retry-<ms>`. One killed
        // mid-request belongs to the row it was retrying, which still has its audio.
        const retriedKey = RETRY_JOB_ID.exec(job.jobId)?.[1];
        const retriedIndex = retriedKey
          ? loaded.findIndex((row) => row.id === retriedKey || row.jobId === retriedKey)
          : -1;
        if (retriedIndex >= 0) {
          const retried = loaded[retriedIndex];
          if (job.result) {
            loaded[retriedIndex] = {
              ...retried,
              ...job.route,
              text: job.result.text,
              originalText: job.result.text,
              updatedAt: now,
              status: 'completed',
              audioUrl: undefined,
              cleanupWarning: recoveredRawWarning(retried.translationTarget),
              errorMessage: undefined,
              translationTarget: undefined,
              retryCount: (retried.retryCount ?? 0) + 1,
            };
          }
        } else if (!loaded.some((row) => row.id === job.jobId || row.jobId === job.jobId)) {
          if (!job.result && !job.audioUri) continue;
          const recoveredTone =
            job.requestContext === 'keyboard' ? readKeyboardToneSnapshot(job.jobId) : undefined;
          const recoveredRule =
            job.requestContext === 'keyboard'
              ? (readKeyboardStyleRuleSnapshot(job.jobId) ?? undefined)
              : undefined;
          const rawTranslationTarget =
            job.requestContext === 'keyboard' ? keyboardTranslationTargetFor(job.jobId) : undefined;
          const translationTarget =
            job.requestContext === 'keyboard' && recoveredRule
              ? applyStyleRuleToRequest({ translationTarget: rawTranslationTarget }, recoveredRule)
                  .translationTarget
              : rawTranslationTarget;
          loaded.push({
            ...job.route,
            id: job.jobId,
            jobId: job.jobId,
            text: job.result?.text ?? '',
            originalText: job.result?.text,
            createdAt: now,
            updatedAt: now,
            requestContext: job.requestContext,
            ...(recoveredTone ? { keyboardTone: recoveredTone } : {}),
            ...(recoveredRule ? { keyboardStyleRule: recoveredRule } : {}),
            status: job.result ? 'completed' : 'failed',
            audioUrl: job.result ? undefined : job.audioUri,
            cleanupWarning: job.result ? recoveredRawWarning(translationTarget) : undefined,
            // Only a failed row is retried, and its retry translates as the dictation would have.
            translationTarget: job.result ? undefined : translationTarget,
            errorMessage: job.result
              ? undefined
              : 'The provider upload was interrupted. Retry uses the original provider.',
            retryCount: 0,
          });
        }
        recoveredJobIds.push(job.jobId);
      }

      // Expire retained audio for failed rows past the retention window: drop the
      // uri so the row becomes non-retryable, and let the GC below delete the file.
      let mutated =
        stored.some((row) => covered.has(row.id) || (!!row.jobId && covered.has(row.jobId))) ||
        recoveredNativeIds.size > 0 ||
        removedSilentTake ||
        recoveredJobIds.length > 0;
      const stillLive = recoveredNativeIds.size
        ? new Set(AppGroupStorage.takeAuthority.listLive())
        : null;
      const transcripts = loaded
        .filter((row) => !recoveredNativeIds.has(row.id) || stillLive?.has(row.id))
        .map((transcript) => {
          if (
            transcript.status === 'failed' &&
            isManagedTranscriptAudioUri(transcript.audioUrl) &&
            now - transcript.updatedAt > RETAINED_AUDIO_MAX_AGE_MS
          ) {
            mutated = true;
            return { ...transcript, audioUrl: undefined };
          }
          return transcript;
        });
      if (mutated) {
        await StorageService.saveTranscripts(transcripts);
      }
      const current = get().currentTranscript;
      set({
        transcripts,
        currentTranscript:
          current &&
          (covered.has(current.id) ||
            (!!current.jobId && covered.has(current.jobId)) ||
            ((current.takeTracked || current.takeWinnerVersion !== undefined) &&
              (!live?.has(current.id) || !transcripts.some((row) => row.id === current.id))))
            ? null
            : current,
        isLoading: false,
        isLoaded: true,
      });
      if (Platform.OS === 'ios') {
        await eraseRecordingsConfirmed();
        try {
          await eraseVerifiedDirectOutbox();
        } catch (error) {
          if (__DEV__) console.warn('[transcripts] could not erase covered outbox:', error);
        }
      }
      for (const jobId of recoveredJobIds) clearKeyboardProviderRecovery(jobId);
      if (
        recoveredJobIds.length > 0 &&
        transcripts.some(
          (row) =>
            !row.cloudId && !row.localOnly && row.status !== 'failed' && row.text.trim().length > 0,
        )
      ) {
        requestTranscriptionSync();
      }

      // iOS audio can belong to a native or legacy take not represented by a History row.
      // Its journal owns deletion; the JS orphan sweep cannot prove exclusive ownership.
      const keepUris = transcripts
        .map((transcript) => transcript.audioUrl)
        .filter((uri): uri is string => isManagedTranscriptAudioUri(uri));
      for (const job of pendingJobs) {
        if (!recoveredJobIds.includes(job.jobId) && isManagedTranscriptAudioUri(job.audioUri)) {
          keepUris.push(job.audioUri!);
        }
      }
      const swept = await sweepKeptTakeAudio().catch(() => false);
      set({ erasureNotice: erasureNoticeFor(swept) });
      for (const kept of listKeptTakeAudio()) if (kept.uri) keepUris.push(kept.uri);
      const pendingJobId = activeKeyboardJobId;
      const pendingAudio =
        pendingJobId && AppGroupStorage.getItem(`keyboard_upload_audio.${pendingJobId}`);
      if (
        pendingAudio &&
        isManagedTranscriptAudioUri(pendingAudio) &&
        !keepUris.includes(pendingAudio)
      )
        keepUris.push(pendingAudio);
      if (Platform.OS !== 'ios' && !hasUnsettledTake) {
        await garbageCollectTranscriptAudio(keepUris).catch((error) => {
          if (__DEV__) {
            console.warn('[transcripts] audio garbage collection failed:', error);
          }
        });
      }
    } catch (error) {
      const current = get().currentTranscript;
      set({
        transcripts: get().transcripts.filter(
          (row) => !row.takeTracked && row.takeWinnerVersion === undefined,
        ),
        currentTranscript:
          current?.takeTracked || current?.takeWinnerVersion !== undefined ? null : current,
        error: (error as Error).message,
        isLoading: false,
        isLoaded: false,
      });
    }
  };

  return {
    transcripts: [],
    currentTranscript: null,
    isLoading: false,
    isLoaded: false,
    error: null,
    erasureNotice: null,

    loadTranscripts: () => {
      inFlightLoad ??= exclusive(readHistory)
        .then(() => {
          if (!get().isLoaded) return;
          for (const candidate of recoveryCandidates) {
            const row = get().transcripts.find((item) => item.id === candidate.id);
            if (!row || recovering.has(candidate.id) || isProviderJobActive(candidate.id)) continue;
            recovering.add(candidate.id);
            void withActiveProviderJob(candidate.id, async () => {
              try {
                await settleRecoveredTake({
                  row,
                  ordinal: candidate.ordinal,
                  authority: AppGroupStorage.takeAuthority,
                  currentIdentity: () => {
                    const auth = require('@/store/useAuthStore').useAuthStore.getState();
                    return {
                      initialized: auth.isInitialized,
                      identity: auth.user
                        ? { userId: auth.user.id, isAnonymous: auth.user.isAnonymous }
                        : null,
                      localOnlyMode: useProcessingModeStore.getState().activeMode === 'private',
                    };
                  },
                  finish: finishRecoveredTranscription,
                  saveWinner: get().saveTakeWinner,
                  mayFinish: () => {
                    const comparedKey = COMPARISON_JOB_ID.exec(candidate.id)?.[1];
                    return (
                      get().transcripts.some((item) => item.id === candidate.id) &&
                      (!comparedKey ||
                        get().transcripts.some(
                          (item) => item.id === comparedKey || item.jobId === comparedKey,
                        ))
                    );
                  },
                });
                // A comparison whose recording is gone sends nothing; the winner step cancels it.
                const comparedKey = COMPARISON_JOB_ID.exec(candidate.id)?.[1];
                if (
                  comparedKey &&
                  !get().transcripts.some(
                    (item) => item.id === comparedKey || item.jobId === comparedKey,
                  )
                )
                  await get().saveTakeWinner(candidate.id);
              } catch (error) {
                if (__DEV__) console.warn('[transcripts] could not settle recovered take:', error);
              } finally {
                recovering.delete(candidate.id);
              }
            });
          }
        })
        .finally(() => {
          inFlightLoad = null;
        });
      return inFlightLoad;
    },

    saveTakeWinner: async (takeId) => {
      await ensureLoaded();
      return exclusive(async () => {
        const accountKey = currentAccountKey();
        const comparedKey = COMPARISON_JOB_ID.exec(takeId)?.[1];
        if (comparedKey) {
          const rows = get().transcripts;
          const own = rows.find((row) => row.id === takeId || row.jobId === takeId);
          const sourceKept = rows.some(
            (row) => row.id === comparedKey || row.jobId === comparedKey,
          );
          // A recovery that began before the recording was deleted must not publish after it: the
          // comparison is cancelled unless it already is a completed row of its own.
          if (!sourceKept && own?.status !== 'completed') {
            if (own) {
              const kept = rows.filter((row) => row !== own);
              await StorageService.saveTranscripts(kept);
              set({ transcripts: kept });
            }
            if (mayReadTake(takeId, accountKey)) {
              let cancelFailed = false;
              try {
                AppGroupStorage.takeAuthority.cancel(takeId);
              } catch {
                cancelFailed = true;
              }
              const erased = (await eraseRecordingsConfirmed()) && !cancelFailed;
              if (cancelFailed) recordingErasureOpen = true;
              if (!erased)
                set({
                  erasureNotice: keepingKeptCopyWarning(
                    get().erasureNotice,
                    RECORDING_ERASURE_NOTICE,
                  ),
                });
            }
            return false;
          }
        }
        const saved = await saveHistoryWinner(
          AppGroupStorage.takeAuthority,
          takeId,
          get().transcripts,
          () => mayReadTake(takeId, accountKey),
        );
        if (!saved || !mayReadTake(takeId, accountKey)) return false;
        set({ transcripts: saved, error: null });
        await releaseWinnerAudio(takeId);
        return true;
      });
    },

    addTranscript: async (transcript, mayWrite) => {
      await ensureLoaded();
      const id = transcript.id ?? createTranscriptId();
      const now = Date.now();
      const spokenDurationMs = normalizeSpokenDurationMs(transcript.spokenDurationMs);
      const { spokenDurationMs: _rawSpokenDurationMs, ...rest } = transcript;
      const newTranscript: Transcript = {
        ...rest,
        id,
        ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
        // A completed transcript is never retried, so it has no use for its audio.
        audioUrl: undefined,
        status: 'completed',
        errorMessage: undefined,
        retryCount: transcript.retryCount ?? 0,
        createdAt: transcript.createdAt ?? now,
        updatedAt: transcript.createdAt ?? now,
      };

      try {
        const saved = await exclusive(async () => {
          if (mayWrite && !mayWrite()) return false;
          set({ isLoading: true, error: null });
          const transcripts = [
            ...get().transcripts.filter((existing) => existing.id !== newTranscript.id),
            newTranscript,
          ];
          await StorageService.saveTranscripts(transcripts);
          set({ transcripts, isLoading: false });
          return true;
        });
        if (!saved) return;
        if (newTranscript.jobId) clearKeyboardProviderRecovery(newTranscript.jobId);
        // A local-only take reaches no server: not analytics, not backup.
        if (newTranscript.text.trim() && !newTranscript.localOnly) {
          logTranscriptionCompleted({
            source: newTranscript.requestContext ?? 'recording',
            provider: newTranscript.provider,
          });
          requestTranscriptionSync();
        }
        // Release any retained copy (e.g. a previously-failed row with the same id
        // whose retry just succeeded) once the completed state is persisted.
        // Best-effort: deletion is idempotent and a leftover file is only waste.
        await deleteAudioBestEffort(transcript.audioUrl, 'failed to release retained audio');
      } catch (error) {
        set({ error: (error as Error).message, isLoading: false });
        throw error;
      }
    },

    addFailedTranscript: async (transcript, options) => {
      await ensureLoaded();
      return exclusive(async () => {
        const id = transcript.id ?? createTranscriptId();
        const now = Date.now();
        if (options?.mayWrite && !options.mayWrite()) return;
        if (!transcript.audioUrl) throw new Error('Audio file not found');
        const audioUrl =
          transcript.takeTracked || isManagedTranscriptAudioUri(transcript.audioUrl)
            ? transcript.audioUrl
            : await retainTranscriptAudio(transcript.audioUrl, {
                transcriptId: id,
                audioFileName: transcript.audioFileName,
                audioMimeType: transcript.audioMimeType,
                keepSource: options?.keepSourceAudio,
              });
        if (options?.mayWrite && !options.mayWrite()) return;

        const failedSpokenDurationMs = normalizeSpokenDurationMs(transcript.spokenDurationMs);
        const failedTranscript: Transcript = {
          id,
          text: '',
          createdAt: transcript.createdAt ?? now,
          updatedAt: transcript.createdAt ?? now,
          audioUrl,
          audioFileName: transcript.audioFileName,
          audioMimeType: transcript.audioMimeType,
          duration: transcript.duration,
          ...(failedSpokenDurationMs !== undefined
            ? { spokenDurationMs: failedSpokenDurationMs }
            : {}),
          provider: transcript.provider,
          ...(transcript.takeTracked ? { takeTracked: true } : {}),
          ...(transcript.localOnly ? { localOnly: true } : {}),
          inferenceRoute: transcript.inferenceRoute,
          cleanupRoute: transcript.cleanupRoute,
          cleanupUnavailable: transcript.cleanupUnavailable,
          status: 'failed',
          errorMessage: transcript.errorMessage,
          requestContext: transcript.requestContext,
          keyboardTone: transcript.keyboardTone,
          ...(transcript.keyboardStyleRule
            ? { keyboardStyleRule: transcript.keyboardStyleRule }
            : {}),
          translationTarget: transcript.translationTarget,
          jobId: transcript.jobId,
          ...(transcript.clientTranscriptionId
            ? { clientTranscriptionId: transcript.clientTranscriptionId }
            : {}),
          retryCount: 0,
        };

        set({ isLoading: true, error: null });
        try {
          const transcripts = [
            ...get().transcripts.filter((existing) => existing.id !== id),
            failedTranscript,
          ];
          await StorageService.saveTranscripts(transcripts);
          set({ transcripts, isLoading: false });
          if (failedTranscript.jobId && !failedTranscript.takeTracked)
            clearKeyboardProviderRecovery(failedTranscript.jobId);
        } catch (error) {
          set({ error: (error as Error).message, isLoading: false });
          throw error;
        }
      });
    },

    retryTranscript: async (id, options) => {
      await ensureLoaded();
      const current = get().transcripts.find((t) => t.id === id);
      if (!current) throw new Error('Transcript not found');
      // A comparison's Retry never sends once the recording it compared is gone.
      const comparedOf = COMPARISON_JOB_ID.exec(current.jobId ?? current.id)?.[1];
      if (
        comparedOf &&
        current.status !== 'completed' &&
        !get().transcripts.some((row) => row.id === comparedOf || row.jobId === comparedOf)
      ) {
        throw new Error('The recording this compared was deleted.');
      }
      // "Try with…": the saved take reruns through the chosen profile only; a keyboard take or a
      // Local one keeps its own route, since its audio may not leave this iPhone.
      let profileJob: ReturnType<typeof snapshotNamedProfileJob>;
      if (options?.profileId) {
        const profile = findDictationProfile(
          useConfigStore.getState().config?.dictationProfiles,
          options.profileId,
        );
        const issue = tryWithProfileIssue(current, profile);
        if (issue) throw new Error(issue);
        profileJob = snapshotNamedProfileJob(profile!, true);
      }
      if (current.takeTracked && !options?.profileId) {
        const { useAuthStore } =
          require('@/store/useAuthStore') as typeof import('@/store/useAuthStore');
        const auth = useAuthStore.getState();
        const identity = auth.user
          ? { userId: auth.user.id, isAnonymous: auth.user.isAnonymous }
          : null;
        set({ isLoading: true, error: null });
        try {
          const stillWanted = () =>
            get().transcripts.some((row) => row.id === id) &&
            (!comparedOf ||
              get().transcripts.some((row) => row.id === comparedOf || row.jobId === comparedOf));
          const outcome = await retryNativeKeyboardTake({
            row: current,
            authority: AppGroupStorage.takeAuthority,
            decodeContext: decodeNativeTakeContext,
            identity,
            initialized: auth.isInitialized,
            localOnlyMode: useProcessingModeStore.getState().activeMode === 'private',
            process: (request) =>
              transcribeAndCleanup(request, {
                shouldCancel: () => !stillWanted(),
                sourceGone: () => !stillWanted(),
              }),
            stillWanted,
            saveWinner: get().saveTakeWinner,
          });
          if (outcome === 'waiting') throw new Error('An earlier attempt is still settling.');
          if (outcome === 'silent') {
            await exclusive(async () => {
              const winner = AppGroupStorage.takeAuthority.readWinner(id);
              if (!winner?.silent) throw new Error('The winning take is no longer available.');
              const transcripts = get().transcripts.filter((row) => row.id !== id);
              await StorageService.saveTranscripts(transcripts);
              set({
                transcripts,
                currentTranscript:
                  get().currentTranscript?.id === id ? null : get().currentTranscript,
              });
            });
            throw new Error('No speech detected.');
          }
          const saved = get().transcripts.find((row) => row.id === id);
          if (!saved || saved.status !== 'completed')
            throw new Error('The winning take is not saved in History.');
          return saved;
        } finally {
          set({ isLoading: false });
        }
      }
      // "Try with…" reads the copy the kept-audio index holds, which exists only while Keep recent
      // recordings kept it and until the expiry it was given (7 days from the dictation); a take
      // the native owner settled has no file of its own. The result is its own row, never the take's.
      const keptSource = keptTakeAudioFor(id)?.uri;
      // Only the index says a row is a Home dictation, so "Try with…" never falls back to a file of
      // the row's own, which a note or meeting dictation has too.
      const sourceAudio =
        keptSource ?? (current.takeTracked || options?.profileId ? undefined : current.audioUrl);
      if (!sourceAudio) {
        throw new Error(
          current.takeTracked
            ? 'This recording is no longer kept on this iPhone.'
            : 'Audio file not found',
        );
      }
      // The kept copy belongs to the index, which alone erases it.
      const ownsSource = !current.takeTracked && !keptSource;

      if (!(await transcriptAudioExists(sourceAudio))) {
        const message = 'Audio file not found';
        // A "Try with…" leaves the recording's own row exactly as it was.
        if (options?.profileId) throw new Error(message);
        await get().updateTranscript(id, {
          status: 'failed',
          errorMessage: message,
          retryCount: (current.retryCount ?? 0) + 1,
        });
        throw new Error(message);
      }

      if (current.provider === 'byok' && !current.inferenceRoute) {
        throw new Error('The original provider route is unavailable. Start a new transcription.');
      }
      const { activeMode } = useProcessingModeStore.getState();
      const scope = current.requestContext === 'file' ? 'upload' : 'dictation';
      // Provider recordings keep their original route, and so does a keyboard Local take, which
      // must never leave this iPhone. Other Cloud and On-Device recordings follow the current mode,
      // including the provider it now selects; in Local Mode, uploads follow what is chosen for them.
      const rerouted =
        profileJob ??
        (current.provider !== 'byok' &&
        !current.localOnly &&
        (activeMode === 'providers' || (activeMode === 'private' && scope === 'upload'))
          ? snapshotTranscriptionJob(scope)
          : undefined);
      const provider =
        rerouted?.provider ??
        (current.localOnly
          ? 'local'
          : current.provider === 'byok'
            ? 'byok'
            : activeMode === 'private'
              ? 'local'
              : 'cloud');
      const inferenceRoute = rerouted ? rerouted.inferenceRoute : current.inferenceRoute;
      const textRoutes =
        rerouted ?? (provider === current.provider ? current : snapshotTextInference(provider));
      if (provider !== 'local' && activeMode === 'private' && scope === 'dictation') {
        throw new Error(
          'This recording used a remote provider. Change Dictation from On-Device in Account → AI Models to retry its original route.',
        );
      }
      // "Try with…" adds the result as its own row and leaves the recording's row, with its audio
      // and error, to Retry; a Retry has no second row to keep, so it settles the row itself.
      const keepsOriginal = Boolean(options?.profileId);
      const retryCount = keepsOriginal ? 0 : (current.retryCount ?? 0) + 1;
      const retryJobId = `${current.jobId ?? id}-${keepsOriginal ? 'compare' : 'retry'}-${Date.now()}`;
      // A second row with the first row's client id would be one dictation to the backup.
      const retryClientTranscriptionId = keepsOriginal
        ? retryJobId
        : (current.clientTranscriptionId ?? current.jobId ?? retryJobId);
      const tempUris: string[] = [];
      let audioUri = sourceAudio;
      let fileName = current.audioFileName;
      let mimeType = current.audioMimeType;
      let transcodedDurationMs: number | undefined;

      set({ isLoading: true, error: null });
      retainActiveRetryAudio(sourceAudio);
      try {
        if (provider === 'local' && !isWavAudioFile(current) && AudioTools.isAvailable()) {
          const transcoded = await AudioTools.transcodeToWav(sourceAudio);
          audioUri = transcoded.uri;
          fileName = `${id}-retry.wav`;
          mimeType = 'audio/wav';
          transcodedDurationMs = normalizeSpokenDurationMs(transcoded.durationMs);
          tempUris.push(transcoded.uri);
        }

        if (keepsOriginal && Platform.OS === 'ios' && profileJob) {
          // The comparison is a take of its own under the native owner, never a request of this row.
          const { useAuthStore } =
            require('@/store/useAuthStore') as typeof import('@/store/useAuthStore');
          const auth = useAuthStore.getState();
          const identity = auth.user
            ? { userId: auth.user.id, isAnonymous: auth.user.isAnonymous }
            : null;
          const authority = AppGroupStorage.takeAuthority;
          const earlier = unfinishedComparisons(
            authority.listLive(),
            current.jobId ?? id,
            (takeId) => {
              const winner = authority.readWinner(takeId);
              return !!winner && (winner.silent === true || winner.historyAcknowledged === true);
            },
          );
          if (earlier.length > 0) {
            throw new Error(
              'An earlier comparison of this recording is still settling. Its result will appear without sending the recording again.',
            );
          }
          const epoch = keptAudioEpoch();
          // An abandoned comparison cancels its take; its copy of the recording goes with the next
          // verified erasure, which must not wait for a restart.
          const settledComparison = await compareWithProfileTake({
            row: current,
            sourceAudio,
            job: profileJob,
            language: getPreferredTranscriptionLanguage() ?? null,
            identity,
            authority,
            sourceIsPresent: () =>
              keptAudioEpoch() === epoch &&
              get().transcripts.some((t) => t.id === id) &&
              useAuthStore.getState().user?.id === identity?.userId,
            process: async (request, lifecycle) => {
              const temporary: string[] = [];
              try {
                if (
                  request.provider === 'local' &&
                  !isWavAudioFile(current) &&
                  AudioTools.isAvailable()
                ) {
                  const converted = await AudioTools.transcodeToWav(request.audioUri);
                  temporary.push(converted.uri);
                  return await transcribeAndCleanup(
                    {
                      ...request,
                      audioUri: converted.uri,
                      fileName: `${id}-retry.wav`,
                      mimeType: 'audio/wav',
                    },
                    lifecycle,
                  );
                }
                return await transcribeAndCleanup(request, lifecycle);
              } finally {
                await AudioTools.cleanup(temporary).catch(() => undefined);
              }
            },
            saveWinner: get().saveTakeWinner,
            onFailed: (row, mayWriteRow) =>
              get().addFailedTranscript(row, { mayWrite: mayWriteRow }),
          }).catch(async (error: unknown) => {
            if (!(await eraseRecordingsConfirmed()))
              set({
                erasureNotice: keepingKeptCopyWarning(
                  get().erasureNotice,
                  RECORDING_ERASURE_NOTICE,
                ),
              });
            throw error;
          });
          const { id: comparedId, outcome } = settledComparison;
          if (outcome === 'silent') throw new Error('No speech detected.');
          const saved = get().transcripts.find((t) => t.id === comparedId);
          if (!saved || saved.status !== 'completed')
            throw new Error('The comparison is still settling. Its result will appear on its own.');
          return saved;
        }

        const processed = await transcribeAndCleanup(
          {
            audioUri,
            provider,
            localOnly: current.localOnly,
            inferenceRoute,
            cleanupRoute:
              textRoutes.cleanupRoute ??
              (provider !== 'byok'
                ? { mode: provider === 'local' ? 'local' : 'openwhispr', scope: 'cleanup' }
                : undefined),
            cleanupUnavailable:
              textRoutes.cleanupUnavailable ??
              (provider === 'byok' && !textRoutes.cleanupRoute
                ? 'The original cleanup route is unavailable. Your raw transcript is saved.'
                : undefined),
            language:
              current.requestContext === 'file'
                ? getUploadAndMeetingLanguage()
                : getPreferredTranscriptionLanguage(),
            fileName,
            mimeType,
            jobId: retryJobId,
            clientTranscriptionId: retryClientTranscriptionId,
            ...(profileJob?.profile ? { profile: profileJob.profile } : {}),
            ...(profileJob?.localModel ? { localModel: profileJob.localModel } : {}),
            ...(profileJob?.cleanupEnabled === false ? { cleanupEnabled: false } : {}),
            requestContext: current.requestContext ?? 'recording',
            // History holds dictations and uploads only; meetings are notes.
            purpose: scope,
            keyboardTone: current.requestContext === 'keyboard' ? current.keyboardTone : undefined,
            keyboardStyleRule:
              current.requestContext === 'keyboard' ? current.keyboardStyleRule : undefined,
            // A keyboard Local take never translates: the take must not leave this iPhone.
            translationTarget:
              current.requestContext === 'keyboard' && !current.localOnly
                ? current.translationTarget
                : undefined,
          },
          {
            // An ordinary Retry already underway stops sending once its row, or the recording a
            // comparison compared, has been deleted or tombstoned.
            shouldCancel: () =>
              !get().transcripts.some((row) => row.id === id) ||
              (!!comparedOf &&
                !get().transcripts.some(
                  (row) => row.id === comparedOf || row.jobId === comparedOf,
                )),
            sourceGone: () =>
              !get().transcripts.some((row) => row.id === id) ||
              (!!comparedOf &&
                !get().transcripts.some(
                  (row) => row.id === comparedOf || row.jobId === comparedOf,
                )),
          },
        );

        const spokenDurationMs =
          scope === 'dictation'
            ? (normalizeSpokenDurationMs(current.spokenDurationMs) ??
              transcodedDurationMs ??
              normalizeSpokenDurationMs(current.duration ? current.duration * 1000 : undefined))
            : normalizeSpokenDurationMs(current.spokenDurationMs);

        const {
          cloudId: _cloudId,
          syncedAt: _syncedAt,
          syncRejected: _syncRejected,
          ...unsynced
        } = current;
        const updated: Transcript = {
          ...(keepsOriginal ? unsynced : current),
          ...(keepsOriginal ? { id: createTranscriptId(), jobId: retryJobId } : {}),
          ...(keepsOriginal ? { takeTracked: undefined, takeWinnerVersion: undefined } : {}),
          text: processed.text,
          originalText: processed.originalText,
          run: processed.transcription.run,
          duration: processed.transcription.duration,
          ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
          provider: processed.transcription.provider,
          inferenceRoute: processed.transcription.inferenceRoute,
          cleanupRoute: processed.transcription.cleanupRoute,
          cleanupUnavailable: processed.transcription.cleanupUnavailable,
          cleanupWarning: processed.transcription.cleanupWarning,
          translatedTo: processed.translatedTo,
          // Retry succeeded: the row is completed and no longer retryable.
          translationTarget: undefined,
          clientTranscriptionId: retryClientTranscriptionId,
          ...(isOfflineProfile(profileJob?.profile) ? { localOnly: true } : {}),
          audioUrl: undefined,
          status: 'completed',
          errorMessage: undefined,
          retryCount,
          ...(keepsOriginal ? { createdAt: Date.now() } : {}),
          updatedAt: Date.now(),
        };
        let persisted = false;
        await exclusive(async () => {
          const existing = get().transcripts;
          if (!existing.some((t) => t.id === id)) {
            set({ isLoading: false });
            return;
          }
          const transcripts = keepsOriginal
            ? [...existing, updated]
            : existing.map((t) => (t.id === id ? updated : t));
          await StorageService.saveTranscripts(transcripts);
          set({ transcripts, isLoading: false });
          persisted = true;
        });
        // Clear removed the source mid-run: nothing was saved, so nothing is reported or synced, and
        // the audio Clear spared for the in-flight read is erased once no read still needs it.
        if (!persisted) {
          if (ownsSource) eraseWhenUnused(sourceAudio);
          return updated;
        }
        if (updated.text.trim() && !updated.localOnly) {
          logTranscriptionCompleted({
            source: updated.requestContext ?? 'recording',
            provider: updated.provider,
          });
          requestTranscriptionSync();
        }
        // Release the retained audio once the completed state is persisted, the
        // same way a first-pass success does.
        if (!keepsOriginal && ownsSource) {
          // A successful retry of a legacy row releases its last source file; a dictation with the
          // keep setting on is copied aside first, so its seven-day copy exists. Only a
          // keyboard row is known to be a dictation: an older 'recording' row is the same tag for
          // a Home dictation, a note's dictation and a meeting, and nothing on it says which, so
          // it keeps nothing.
          if (current.requestContext === 'keyboard' && keepsSuccessfulAudio()) {
            const epoch = keptAudioEpoch();
            await keepTakeAudio({
              id,
              sourceUri: sourceAudio,
              fileName: current.audioFileName,
              mimeType: current.audioMimeType,
              mayKeep: () =>
                keptAudioEpoch() === epoch && get().transcripts.some((t) => t.id === id),
            }).catch(() => undefined);
          }
          eraseWhenUnused(sourceAudio);
        }
        return updated;
      } catch (error) {
        const updated: Transcript = {
          ...current,
          // A rerouted Cloud or On-Device recording keeps its own route, so the next
          // retry follows the current mode instead of staying on this provider.
          ...(rerouted
            ? {}
            : {
                provider,
                inferenceRoute,
                cleanupRoute: textRoutes.cleanupRoute,
                cleanupUnavailable: textRoutes.cleanupUnavailable,
              }),
          status: 'failed',
          errorMessage: toFriendlyTranscriptionErrorMessage(error),
          retryCount,
          updatedAt: Date.now(),
        };
        let rowStillExists = false;
        await exclusive(async () => {
          const existing = get().transcripts;
          rowStillExists = existing.some((t) => t.id === id);
          if (!rowStillExists || keepsOriginal) {
            set({ isLoading: false });
            return;
          }
          const transcripts = existing.map((t) => (t.id === id ? updated : t));
          await StorageService.saveTranscripts(transcripts);
          set({ transcripts, isLoading: false });
        });
        // If history was cleared while this retry ran, clearTranscripts() spared our audio
        // so the in-flight read wouldn't break; now that the retry has settled, delete it.
        if (!rowStillExists && ownsSource) eraseWhenUnused(sourceAudio);
        throw error;
      } finally {
        await releaseActiveRetryAudio(sourceAudio);
        // The row keeps its own audio and result, so the retry's recovery entry is
        // never needed once the retry settles.
        clearKeyboardProviderRecovery(retryJobId);
        await AudioTools.cleanup(tempUris).catch((cleanupError) => {
          if (__DEV__) {
            console.warn('[transcripts] failed to clean up retry temp audio:', cleanupError);
          }
        });
      }
    },

    updateTranscript: async (id, updates) => {
      set({ isLoading: true, error: null });
      try {
        await ensureLoaded();
        await exclusive(async () => {
          const transcripts = get().transcripts.map((t) =>
            t.id === id ? { ...t, ...updates, updatedAt: Date.now() } : t,
          );
          await StorageService.saveTranscripts(transcripts);
          set({ transcripts, isLoading: false });
        });
      } catch (error) {
        set({ error: (error as Error).message, isLoading: false });
      }
    },

    deleteTranscript: async (id) => {
      set({ isLoading: true, error: null });
      try {
        await ensureLoaded();
        let deletedCloudId: string | undefined;
        let clearedRefusal = false;
        let audioUrlToDelete: string | undefined;
        let recordingsErased = true;
        await exclusive(async () => {
          const target = get().transcripts.find((t) => t.id === id);
          deletedCloudId = target?.cloudId;
          audioUrlToDelete = target?.audioUrl;
          let abandoned: { takeIds: string[]; rows: Transcript[] } = { takeIds: [], rows: [] };
          if (target && Platform.OS === 'ios') {
            try {
              abandoned = comparisonsOf(
                [target.id, ...(target.jobId ? [target.jobId] : [])],
                get().transcripts,
                AppGroupStorage.takeAuthority.listLive(),
              );
            } catch {
              // An unreadable owner cancels nothing here; the next load cancels what it finds.
            }
          }
          const transcripts = get().transcripts.filter(
            (t) => t.id !== id && !abandoned.rows.includes(t),
          );
          // The native owner stops the take before the row goes, so nothing can admit, retry or
          // publish from a recording the user deleted; if it refuses, the row stays.
          if (Platform.OS === 'ios' && target && !removeTakeOwner(target)) {
            refusedTombstoneIds.add(id);
            set({
              erasureNotice: keepingKeptCopyWarning(get().erasureNotice, RECORDING_ERASURE_NOTICE),
              isLoading: false,
            });
            throw new Error('The recording could not be removed. Try deleting it again.');
          }
          // Cancel unfinished comparisons before saving History or erasing kept audio so upload
          // admission closes first. A failed cancel is not a confirmed erasure.
          let cancelFailed = false;
          if (Platform.OS === 'ios') {
            for (const takeId of abandoned.takeIds) {
              try {
                AppGroupStorage.takeAuthority.cancel(takeId);
              } catch (cancelError) {
                cancelFailed = true;
                if (__DEV__) console.warn('[transcripts] could not cancel take:', cancelError);
              }
            }
          }
          await StorageService.saveTranscripts(transcripts);
          clearedRefusal = refusedTombstoneIds.delete(id);
          if (deletedCloudId) {
            queueCloudTranscriptionDelete(deletedCloudId);
          }
          if (Platform.OS === 'ios') {
            try {
              recordingsErased = (await eraseRecordingsConfirmed()) && !cancelFailed;
              if (cancelFailed) recordingErasureOpen = true;
            } catch (cleanupError) {
              recordingsErased = false;
              recordingErasureOpen = true;
              if (__DEV__)
                console.warn('[transcripts] could not erase deleted audio:', cleanupError);
            }
          } else {
            await deleteManagedTranscriptAudio(target?.audioUrl);
          }
          const current = get().currentTranscript;
          set({
            transcripts,
            ...(current?.id === id ? { currentTranscript: null } : {}),
            isLoading: false,
          });
        });
        await deleteAudioBestEffort(audioUrlToDelete, 'failed to release deleted transcript audio');
        const keptCopyErased = await eraseKeptTakeAudio([id]).catch(() => false);
        if (deletedCloudId) {
          requestTranscriptionSync();
        }
        if (!keptCopyErased || !recordingsErased) {
          set({
            erasureNotice: keepingKeptCopyWarning(
              get().erasureNotice,
              erasureNoticeFor(keptCopyErased),
            ),
          });
          throw new Error(
            keptCopyErased
              ? 'The recording could not be confirmed erased yet; it is tried again on the next start.'
              : 'The kept recording could not be erased yet; the next app start retries.',
          );
        }
        // Only the recording notice is recomputed: this Delete erased its own kept copy, not another
        // recording's, whose warning stays until a sweep confirms it.
        if (clearedRefusal && get().erasureNotice !== KEPT_COPY_NOTICE) {
          set({ erasureNotice: erasureNoticeFor(true) });
        }
      } catch (error) {
        set({ error: (error as Error).message, isLoading: false });
      }
    },

    setCurrentTranscript: (transcript) => {
      set({ currentTranscript: transcript });
    },

    clearTranscripts: async (options) => {
      const deleteFromCloud = options?.deleteFromCloud !== false;
      try {
        let queuedCloudDeletes = false;
        await exclusive(async () => {
          set({ isLoading: true, error: null });
          let erasureIncomplete = false;
          let historyErasureUnconfirmed = false;
          const stored =
            Platform.OS === 'ios'
              ? await StorageService.getTranscripts()
              : get().isLoaded
                ? get().transcripts
                : await StorageService.getTranscripts().catch(() => []);
          if (Platform.OS === 'ios') {
            AppGroupStorage.takeAuthority.clear(JSON.stringify(stored));
          }
          historyEpoch += 1;
          await StorageService.clearTranscripts();
          let keptCopyErased = true;
          if (!(await eraseKeptTakeAudio().catch(() => false))) {
            keptCopyErased = false;
            erasureIncomplete = true;
            set({ erasureNotice: KEPT_COPY_NOTICE });
          }
          if (deleteFromCloud) {
            const cloudIds = stored
              .map((row) => row.cloudId)
              .filter((cloudId): cloudId is string => Boolean(cloudId));
            if (cloudIds.length > 0) {
              queueCloudTranscriptionDeletes(cloudIds);
              queuedCloudDeletes = true;
            }
          } else {
            // Local-only clear while cloud backup is off: reset the pull cursor
            // so re-enabling cloud backup later re-downloads cloud history.
            clearTranscriptionsPullCursor();
          }
          try {
            if ((await StorageService.getTranscripts()).length !== 0)
              historyErasureUnconfirmed = true;
          } catch {
            historyErasureUnconfirmed = true;
          }
          // Only a stored clear retires the refusals; their rows are gone with it.
          if (!historyErasureUnconfirmed) refusedTombstoneIds.clear();
          if (Platform.OS === 'ios') {
            // The proof reads History, so it runs only once the rows that named this audio are gone.
            try {
              if (historyErasureUnconfirmed) throw new Error('History was not cleared.');
              if (!(await eraseRecordingsConfirmed())) erasureIncomplete = true;
            } catch (error) {
              erasureIncomplete = true;
              recordingErasureOpen = true;
              if (__DEV__) console.warn('[transcripts] could not erase covered audio:', error);
            }
          }
          set({
            transcripts: [],
            currentTranscript: null,
            isLoaded: true,
            ...(historyErasureUnconfirmed
              ? {}
              : { erasureNotice: erasureNoticeFor(keptCopyErased) }),
          });

          try {
            const audioToDelete = new Set<string>();
            for (const row of stored) {
              if (
                Platform.OS !== 'ios' &&
                row.audioUrl &&
                !activeRetryAudioUris.has(row.audioUrl)
              ) {
                audioToDelete.add(row.audioUrl);
              }
            }

            if (clearIdleKeyboardRecovery(audioToDelete)) erasureIncomplete = true;

            // Drop queued keyboard direct-dictation outbox records and cancel any in-flight drain.
            await clearDirectOutbox().catch((cleanupError) => {
              erasureIncomplete = true;
              if (__DEV__) {
                console.warn('[transcripts] failed to clear keyboard direct outbox:', cleanupError);
              }
            });

            const deletions = await Promise.allSettled(
              [...audioToDelete].map((uri) => deleteManagedTranscriptAudio(uri)),
            );
            if (deletions.some((deletion) => deletion.status === 'rejected')) {
              erasureIncomplete = true;
            }
          } finally {
            set({ isLoading: false });
          }
          if (historyErasureUnconfirmed) {
            throw new Error('Failed to clear transcription history');
          }
          if (erasureIncomplete) {
            if (recordingErasureOpen && !get().erasureNotice)
              set({ erasureNotice: RECORDING_ERASURE_NOTICE });
            throw new Error('History was cleared, but some recovery data could not be erased.');
          }
        });
        if (queuedCloudDeletes) {
          requestTranscriptionSync();
        }
      } catch (error) {
        set({
          error: getErrorMessage(error, 'Failed to clear transcription history'),
          isLoading: false,
        });
        throw error;
      }
    },

    getHistoryEpoch: () => historyEpoch,
    getAccountSwitchEpoch: () => accountSwitchEpoch,

    getUnsyncedTranscripts: async () => {
      await ensureLoaded();
      return exclusive(async () =>
        get().transcripts.filter(
          (t) =>
            !t.cloudId &&
            !t.localOnly &&
            !t.syncRejected &&
            t.status !== 'failed' &&
            typeof t.text === 'string' &&
            t.text.trim().length > 0,
        ),
      );
    },

    applySyncedTranscriptions: async (remoteItems, expectedEpoch) => {
      if (remoteItems.length === 0) return true;
      await ensureLoaded();
      const audioToDelete: string[] = [];
      const tombstonedIds: string[] = [];
      const abandonedTakeIds: string[] = [];
      let cancelFailed = false;
      let removalRefused = false;
      let clearedRefusal = false;
      await exclusive(async () => {
        if (expectedEpoch !== undefined && expectedEpoch !== historyEpoch) return;
        const pendingDeletes = getPendingDeleteCloudIds();
        const now = Date.now();
        const rows = [...get().transcripts];
        const removedIndices = new Set<number>();
        const byCloudId = new Map<string, number[]>();
        const byClientId = new Map<string, number[]>();
        const byJobId = new Map<string, number[]>();
        const byId = new Map<string, number[]>();

        const addIndex = (map: Map<string, number[]>, key: string | undefined, idx: number) => {
          if (!key) return;
          const bucket = map.get(key);
          if (bucket) bucket.push(idx);
          else map.set(key, [idx]);
        };

        const indexRow = (row: Transcript, idx: number) => {
          addIndex(byCloudId, row.cloudId, idx);
          addIndex(byClientId, row.clientTranscriptionId, idx);
          addIndex(byJobId, row.jobId, idx);
          addIndex(byId, row.id, idx);
        };

        rows.forEach((row, idx) => indexRow(row, idx));

        const findMatchingIndices = (remote: RemoteTranscription): number[] => {
          const matches = new Set<number>();
          const collect = (map: Map<string, number[]>, key: string | null | undefined) => {
            if (!key) return;
            const bucket = map.get(key);
            if (!bucket) return;
            for (const idx of bucket) {
              if (!removedIndices.has(idx)) matches.add(idx);
            }
          };
          collect(byCloudId, remote.id);
          if (remote.client_transcription_id) {
            collect(byClientId, remote.client_transcription_id);
            collect(byJobId, remote.client_transcription_id);
            collect(byId, remote.client_transcription_id);
          }
          return [...matches];
        };

        let mutated = false;
        const removedRefusalIds: string[] = [];
        let removedCurrent = false;
        const currentId = get().currentTranscript?.id;

        for (const remote of remoteItems) {
          if (remote.deleted_at) {
            for (const idx of findMatchingIndices(remote)) {
              const row = rows[idx];
              // A row stays until its take's owner has accepted the removal; the next pass retries.
              if (Platform.OS === 'ios' && !removeTakeOwner(row)) {
                removalRefused = true;
                refusedTombstoneIds.add(row.id);
                continue;
              }
              removedRefusalIds.push(row.id);
              removedIndices.add(idx);
              tombstonedIds.push(row.id);
              mutated = true;
              if (row.id === currentId) removedCurrent = true;
              if (row.audioUrl && !activeRetryAudioUris.has(row.audioUrl)) {
                audioToDelete.push(row.audioUrl);
              }
            }
            continue;
          }

          if (pendingDeletes.has(remote.id)) continue;
          if (!remote.text || !remote.text.trim()) continue;

          const matchedIndices = findMatchingIndices(remote);
          if (matchedIndices.length > 0) {
            const idx = matchedIndices[0];
            const existing = rows[idx];
            const nextClientId = remote.client_transcription_id ?? existing.clientTranscriptionId;
            const upgradedFailed = existing.status === 'failed';
            if (
              existing.cloudId !== remote.id ||
              existing.clientTranscriptionId !== nextClientId ||
              upgradedFailed
            ) {
              if (
                upgradedFailed &&
                existing.audioUrl &&
                !activeRetryAudioUris.has(existing.audioUrl)
              ) {
                audioToDelete.push(existing.audioUrl);
              }
              const updatedRow: Transcript = {
                ...existing,
                cloudId: remote.id,
                ...(nextClientId ? { clientTranscriptionId: nextClientId } : {}),
                syncedAt: now,
                ...(upgradedFailed
                  ? {
                      text: remote.text,
                      ...(remote.raw_text ? { originalText: remote.raw_text } : {}),
                      status: 'completed' as const,
                      errorMessage: undefined,
                      audioUrl: undefined,
                    }
                  : {}),
              };
              rows[idx] = updatedRow;
              indexRow(updatedRow, idx);
              mutated = true;
            }
            continue;
          }

          const createdAt = parseTimestampMs(remote.created_at, now);
          const updatedAt = parseTimestampMs(remote.updated_at, createdAt);
          const spokenDurationMs = normalizeSpokenDurationMs(remote.audio_duration_ms ?? undefined);
          const requestContext = normalizeSyncedRequestContext(remote.source);
          const inserted: Transcript = {
            id: remote.client_transcription_id || `cloud-${remote.id}`,
            cloudId: remote.id,
            ...(remote.client_transcription_id
              ? { clientTranscriptionId: remote.client_transcription_id }
              : {}),
            syncedAt: now,
            text: remote.text,
            ...(remote.raw_text ? { originalText: remote.raw_text } : {}),
            createdAt,
            updatedAt,
            ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
            ...(requestContext ? { requestContext } : {}),
            provider: normalizeSyncedProvider(remote.provider),
            status: 'completed',
            retryCount: 0,
          };
          const newIdx = rows.push(inserted) - 1;
          indexRow(inserted, newIdx);
          mutated = true;
        }

        // A removed recording takes its unfinished comparisons with it: their takes are cancelled so
        // native upload admission closes, and their placeholders leave persisted History before the
        // verified erasure, which refuses a copy a row still names.
        let placeholders: Transcript[] = [];
        if (removedIndices.size > 0 && Platform.OS === 'ios') {
          const keys = [...removedIndices].flatMap((idx) => {
            const row = rows[idx];
            return row.jobId ? [row.id, row.jobId] : [row.id];
          });
          let liveIds: string[] = [];
          try {
            liveIds = AppGroupStorage.takeAuthority.listLive();
          } catch {
            // An unreadable owner cancels nothing here; the next load cancels what it finds.
          }
          const abandoned = comparisonsOf(keys, rows, liveIds);
          placeholders = abandoned.rows;
          abandonedTakeIds.push(...abandoned.takeIds);
          if (placeholders.length > 0) mutated = true;
        }

        if (mutated) {
          const next =
            removedIndices.size > 0 || placeholders.length > 0
              ? rows.filter((row, idx) => !removedIndices.has(idx) && !placeholders.includes(row))
              : rows;
          if (Platform.OS === 'ios') {
            for (const takeId of abandonedTakeIds) {
              try {
                AppGroupStorage.takeAuthority.cancel(takeId);
              } catch (cancelError) {
                cancelFailed = true;
                if (__DEV__) console.warn('[transcripts] could not cancel take:', cancelError);
              }
            }
          }
          await StorageService.saveTranscripts(next);
          for (const rowId of removedRefusalIds) {
            clearedRefusal = refusedTombstoneIds.delete(rowId) || clearedRefusal;
          }
          set({
            transcripts: next,
            ...(removedCurrent ? { currentTranscript: null } : {}),
          });
        }
      });

      if (
        tombstonedIds.length > 0 &&
        !(await eraseKeptTakeAudio(tombstonedIds).catch(() => false))
      ) {
        set({
          error: 'A deleted recording could not be erased yet; it will be tried again.',
          erasureNotice: KEPT_COPY_NOTICE,
        });
      }
      if (removalRefused || cancelFailed) {
        if (cancelFailed) recordingErasureOpen = true;
        set({
          erasureNotice: keepingKeptCopyWarning(get().erasureNotice, RECORDING_ERASURE_NOTICE),
        });
      }
      if ((tombstonedIds.length > 0 || abandonedTakeIds.length > 0) && Platform.OS === 'ios') {
        // The takes were removed at their owner before their rows went; this pass proves the erasure.
        const erased = (await eraseRecordingsConfirmed()) && !cancelFailed;
        if (cancelFailed) recordingErasureOpen = true;
        if (!erased && !get().erasureNotice) set({ erasureNotice: RECORDING_ERASURE_NOTICE });
      }
      if (clearedRefusal && get().erasureNotice === RECORDING_ERASURE_NOTICE) {
        set({ erasureNotice: erasureNoticeFor(true) });
      }
      if (audioToDelete.length > 0) {
        await Promise.all(
          audioToDelete.map((uri) =>
            deleteAudioBestEffort(uri, 'failed to release tombstoned transcript audio'),
          ),
        );
      }
      return !removalRefused;
    },

    markTranscriptionsSynced: async (acks, expectedAccountSwitchEpoch) => {
      if (acks.length === 0) return;
      if (
        expectedAccountSwitchEpoch !== undefined &&
        accountSwitchEpoch !== expectedAccountSwitchEpoch
      ) {
        return;
      }
      await ensureLoaded();
      const byLocalId = new Map(acks.map((ack) => [ack.localId, ack]));
      const orphanedCloudIds: string[] = [];
      await exclusive(async () => {
        if (
          expectedAccountSwitchEpoch !== undefined &&
          accountSwitchEpoch !== expectedAccountSwitchEpoch
        ) {
          return;
        }
        const matchedLocalIds = new Set<string>();
        let mutated = false;
        const next = get().transcripts.map((row) => {
          const ack = byLocalId.get(row.id);
          if (!ack) return row;
          matchedLocalIds.add(row.id);
          mutated = true;
          return {
            ...row,
            cloudId: ack.cloudId,
            clientTranscriptionId: ack.clientTranscriptionId,
            syncedAt: ack.syncedAt,
          };
        });
        for (const ack of acks) {
          if (!matchedLocalIds.has(ack.localId)) {
            orphanedCloudIds.push(ack.cloudId);
          }
        }
        if (orphanedCloudIds.length > 0) {
          queueCloudTranscriptionDeletes(orphanedCloudIds);
        }
        if (mutated) {
          await StorageService.saveTranscripts(next);
          set({ transcripts: next });
        }
      });
      if (orphanedCloudIds.length > 0) {
        requestTranscriptionSync();
      }
    },

    markTranscriptionsRejected: async (localIds, expectedAccountSwitchEpoch) => {
      if (localIds.length === 0) return;
      if (
        expectedAccountSwitchEpoch !== undefined &&
        accountSwitchEpoch !== expectedAccountSwitchEpoch
      ) {
        return;
      }
      await ensureLoaded();
      const rejected = new Set(localIds);
      await exclusive(async () => {
        if (
          expectedAccountSwitchEpoch !== undefined &&
          accountSwitchEpoch !== expectedAccountSwitchEpoch
        ) {
          return;
        }
        let mutated = false;
        const next = get().transcripts.map((row) => {
          if (!rejected.has(row.id) || row.syncRejected) return row;
          mutated = true;
          return { ...row, syncRejected: true };
        });
        if (mutated) {
          await StorageService.saveTranscripts(next);
          set({ transcripts: next });
        }
      });
    },

    dropCloudIdsForAccountLink: async () => {
      await ensureLoaded();
      await exclusive(async () => {
        let mutated = false;
        const next = get().transcripts.map((row) => {
          if (
            row.cloudId === undefined &&
            row.syncedAt === undefined &&
            row.syncRejected === undefined
          ) {
            return row;
          }
          mutated = true;
          const {
            cloudId: _cloudId,
            syncedAt: _syncedAt,
            syncRejected: _syncRejected,
            ...rest
          } = row;
          return rest;
        });
        if (mutated) {
          await StorageService.saveTranscripts(next);
          set({ transcripts: next });
        }
      });
    },

    resetForAccountSwitch: async () => {
      // Clear in-memory state immediately so no caller between the auth transition
      // and the queued storage wipe can observe the previous user's transcripts.
      historyEpoch += 1;
      accountSwitchEpoch += 1;
      const snapshotBeforeClear = get().isLoaded ? get().transcripts : null;
      set({ transcripts: [], currentTranscript: null, isLoaded: false, error: null });
      await exclusive(async () => {
        // On iOS the native fence is bound to what History holds on disk, as in Clear.
        const stored =
          Platform.OS === 'ios'
            ? await StorageService.getTranscripts().catch(() => [])
            : (snapshotBeforeClear ?? (await StorageService.getTranscripts().catch(() => [])));
        if (Platform.OS === 'ios') {
          AppGroupStorage.takeAuthority.clear(JSON.stringify(stored));
        }
        await StorageService.clearTranscripts();
        refusedTombstoneIds.clear();
        // A copy that can't be erased stays listed and the next load's sweep retries it.
        const keptErased = await eraseKeptTakeAudio().catch(() => false);
        // The next sweep retries it; until then the person is told, as Clear tells them.
        set({
          transcripts: [],
          currentTranscript: null,
          isLoaded: true,
          erasureNotice: keptErased ? null : KEPT_COPY_NOTICE,
          error: keptErased
            ? null
            : 'The previous account was cleared, but some recovery data could not be erased yet.',
        });
        if (Platform.OS === 'ios') {
          // The proof reads History, so it runs once the previous account's rows are gone.
          if (!(await eraseRecordingsConfirmed()) && !get().erasureNotice)
            set({ erasureNotice: RECORDING_ERASURE_NOTICE });
        }
        const audioToDelete = new Set<string>();
        for (const row of stored) {
          if (Platform.OS !== 'ios' && row.audioUrl && !activeRetryAudioUris.has(row.audioUrl)) {
            audioToDelete.add(row.audioUrl);
          }
        }
        clearIdleKeyboardRecovery(audioToDelete);
        if (audioToDelete.size > 0) {
          await Promise.all(
            [...audioToDelete].map((uri) =>
              deleteAudioBestEffort(uri, 'failed to release audio on account switch'),
            ),
          );
        }
      });
    },
  };
});
