import * as FileSystem from 'expo-file-system/legacy';
import { AppState, Platform } from 'react-native';
import {
  KEYBOARD_BYOK_GUEST,
  KEYBOARD_OPENAI_CREDENTIAL,
  KEYBOARD_OPENAI_ENDPOINT,
  keyboardOpenAIOwner,
} from '@/lib/keyboardDirectOpenAI';
import { captureDictationContext, recordDictationCompleted } from '@/lib/productEvents';
import {
  findActiveStyleRule,
  normalizeStyleRule,
  PRESET_STYLE_TONES,
  type PresetStyleTone,
} from '@/lib/keyboardStyleRules';
import { translationFailureReason } from '@/lib/keyboardTranslation';
import {
  eraseVerifiedDirectOutbox,
  eraseVerifiedDirectOutboxJob,
} from '@/lib/eraseVerifiedDirectOutbox';
import { keepsSuccessfulAudio, keepTakeAudio, keptAudioEpoch } from '@/lib/keptTakeAudio';
import { releaseWinnerAudio } from '@/lib/releaseWinnerAudio';
import { countSpokenWords } from '@/lib/wordCount';
import { normalizeSpokenDurationMs } from '@/lib/dictationStats';
import { CLEANUP_OFF } from '@/config/constants';
import { useAuthStore } from '@/store/useAuthStore';
import {
  getPendingTranscriptReconcile,
  useTranscriptStore,
  type AddTranscriptInput,
  type FailedTranscriptInput,
} from '@/store/useTranscriptStore';
import type { KeyboardStyleRule, KeyboardTone, RunRecord, TranscriptionProvider } from '@/types';
import { AppGroupStorage } from '../../modules/app-group-storage/src';

/** The keyboard's folder in the App Group container (DirectDictationStore.folderName). */
export const KEYBOARD_DIRECT_FOLDER = 'direct-dictations';
/** A pending dictation this old won't be resumed by the keyboard (resumeWindowMs). */
const RESUME_WINDOW_MS = 10 * 60 * 1000;
// Direct capture writes mono Int16 PCM at 16 kHz.
const PCM_BYTES_PER_SECOND = 16_000 * 2;
const FAILED_MESSAGE = "Couldn't transcribe. Tap to retry.";
const JOB_FILE_SUFFIXES = ['pcm', 'body', 'm4a', 'partial.m4a', 'wav'] as const;

// Bumped when history is cleared so an in-flight drain stops before writing pre-clear dictations.
let clearGeneration = 0;

async function removeOutboxJob(files: OutboxFiles, jobId: string, verify = false): Promise<void> {
  const audioNames = JOB_FILE_SUFFIXES.map((suffix) => `${jobId}.${suffix}`);
  const deletions = await Promise.allSettled(audioNames.map((name) => files.remove(name)));
  if (deletions.some((result) => result.status === 'rejected')) {
    throw new Error('The keyboard recording could not be erased.');
  }
  if (verify) {
    const remaining = await files.list();
    if (audioNames.some((name) => remaining.includes(name))) {
      throw new Error('The keyboard recording could not be erased.');
    }
  }
  // Keep the manifest discoverable until all its files have been removed.
  await files.remove(`${jobId}.json`);
}

/** One dictation the keyboard handled (plugins/keyboard-extension/ios/DirectDictationStore.swift). */
interface DirectDictationRecord {
  jobId: string;
  status: 'pending' | 'completed' | 'failed';
  userId: string;
  startedAtMs: number;
  completedAtMs?: number | null;
  durationMs?: number;
  tone?: string;
  styleRuleId?: string | null;
  /** Frozen DirectStyleRule snapshot captured by the keyboard when the take started. */
  styleRule?: {
    id: string;
    mode: string;
    tone?: string | null;
    customStyle?: string | null;
    language?: string | null;
    translationTarget?: string | null;
    translationLabel?: string | null;
  } | null;
  text?: string | null;
  originalText?: string | null;
  cleanupApplied?: boolean | null;
  /** The keyboard asked /api/transcribe for one-step cleanup; absent on Local takes and older records. */
  oneStepCleanupRequested?: boolean | null;
  /**
   * "cloud", "openai", "openwhispr-ribbon-1", "parakeet-v2", "parakeet-v3" or "parakeet-110m"; none
   * on records from before Local existed.
   */
  engine?: string;
  openAIModel?: string | null;
  openAICleanupModel?: string | null;
  openAIAppleCleanup?: boolean | null;
  /** The keyboard's target when the dictation started. */
  translationTarget?: string | null;
  /** Set only when `text` is the translation. */
  translatedTo?: string | null;
  /** The take had a target and `text` was left untranslated (an unchanged reply doesn't count). */
  translationFailed?: boolean | null;
  transferUncertain?: boolean;
  takeTracked?: boolean;
}

export interface OutboxFiles {
  list(): Promise<string[]>;
  read(name: string): Promise<string | null>;
  size(name: string): Promise<number | null>;
  remove(name: string): Promise<void>;
  uri(name: string): string;
}

export interface OutboxDeps {
  /** Null when the App Group container can't be reached. */
  files: OutboxFiles | null;
  now: () => number;
  /** `keyboardOpenAIOwner`; null for nobody, and until sign-in is restored. */
  userId: () => string | null;
  hasTranscript: (jobId: string) => Promise<boolean>;
  migrateCompleted?: (
    jobId: string,
    userId: string,
  ) => 'absent' | 'imported' | 'existing' | 'blocked';
  saveMigrated?: (jobId: string, mayWrite: () => boolean) => Promise<boolean>;
  addTranscript: (input: AddTranscriptInput, mayWrite: () => boolean) => Promise<void>;
  addFailedTranscript: (input: FailedTranscriptInput, mayWrite: () => boolean) => Promise<void>;
  recordCompleted: (input: {
    captureId: string;
    words: number | null;
    occurredAt: number;
    provider: TranscriptionProvider;
  }) => void;
  /** Wraps a raw 16 kHz take in a WAV file beside it; false when it couldn't. */
  wrapPcmAsWav: (pcmName: string, wavName: string) => Promise<boolean>;
  /** Looks up an enabled custom style rule by id for failed-take retry; optional in tests. */
  resolveStyleRule?: (ruleId: string) => KeyboardStyleRule | null;
  /** Waits for any in-flight account-switch transcript wipe before importing rows. */
  waitForAccountReconcile?: () => Promise<void> | null;
  /**
   * Removes a drained job's files only when native code proves no other record owns them, and
   * rejects, leaving everything in place, when it refuses. iOS sets it; elsewhere files are
   * removed directly.
   */
  removeVerified?: (jobId: string) => Promise<void>;
  /**
   * Copies the recording of a legacy completion aside for the seven-day keep, before its files are
   * removed. Resolves without a copy when the setting is off or the copy fails.
   */
  keepSource?: (input: {
    jobId: string;
    uri: string;
    name: string;
    mayKeep: () => boolean;
  }) => Promise<void>;
}

export interface OutboxResult {
  completed: number;
  failed: number;
  dropped: number;
}

function parseRecord(json: string | null): DirectDictationRecord | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as Partial<DirectDictationRecord>;
    if (
      typeof value.jobId !== 'string' ||
      typeof value.userId !== 'string' ||
      typeof value.startedAtMs !== 'number' ||
      !['pending', 'completed', 'failed'].includes(value.status as string)
    ) {
      return null;
    }
    return value as DirectDictationRecord;
  } catch {
    return null;
  }
}

// A take recorded for the keyboard's own Local engine. It must never reach the network, so its
// failed row is marked localOnly: Retry then stays On-Device whatever mode is on. Only "cloud" (or
// no engine, from before Local existed) is Cloud: an engine this build doesn't know stays local.
function isLocalTake(record: DirectDictationRecord): boolean {
  return record.engine != null && record.engine !== 'cloud' && record.engine !== 'openai';
}

// The spoken instruction of a voice assistant request the keyboard ran itself
// (DirectDictationRecord.assistantEngine). It is never a dictation: no History row, no retry.
function isAssistantTake(record: DirectDictationRecord): boolean {
  return record.engine === 'assistant';
}

function styleRuleFromRecord(
  record: DirectDictationRecord,
  resolveById?: (ruleId: string) => KeyboardStyleRule | null,
): KeyboardStyleRule | undefined {
  if (record.styleRule) {
    const raw = record.styleRule;
    const style =
      raw.mode === 'raw'
        ? { mode: 'raw' as const }
        : raw.mode === 'preset' &&
            typeof raw.tone === 'string' &&
            PRESET_STYLE_TONES.includes(raw.tone as PresetStyleTone)
          ? { mode: 'preset' as const, tone: raw.tone as PresetStyleTone }
          : raw.mode === 'custom' && typeof raw.customStyle === 'string'
            ? { mode: 'custom' as const, instruction: raw.customStyle }
            : { mode: 'default' as const };
    const normalized = normalizeStyleRule({
      id: raw.id,
      name: raw.id,
      enabled: true,
      style,
      overrides: {
        language: raw.language ?? undefined,
        translationTarget: raw.translationTarget ?? undefined,
      },
    });
    if (normalized) return normalized;
  }
  if (record.styleRuleId && resolveById) {
    return resolveById(record.styleRuleId) ?? undefined;
  }
  return undefined;
}

// Never translated by the keyboard, so this is the row's only warning. A raw style rule asks for
// no cleanup.
function openAICleanupFailed(record: DirectDictationRecord): boolean {
  return (
    record.engine === 'openai' &&
    Boolean(record.openAICleanupModel || record.openAIAppleCleanup) &&
    record.cleanupApplied === false &&
    record.styleRule?.mode !== 'raw'
  );
}

// A transcript that came back uncleaned is a fallback only when the keyboard asked the transcribe
// request for cleanup: with a custom prompt it never does, and cleans in a pass of its own.
function runRecord(record: DirectDictationRecord): RunRecord | undefined {
  if (record.oneStepCleanupRequested !== true || record.cleanupApplied !== false) return undefined;
  return {
    fallbacks: [
      { stage: 'transcription', reason: 'Combined transcription and cleanup was unavailable.' },
    ],
  };
}

function durationSeconds(record: DirectDictationRecord): number | undefined {
  return record.durationMs ? record.durationMs / 1000 : undefined;
}

/**
 * Brings the keyboard's own dictations into History and the word counters. Usage needs nothing:
 * the server counted the words of a Cloud take, and a Local take uses no plan. A Local take that
 * failed or was cut off becomes a row that retries On-Device; nothing here uploads anything.
 */
export async function drainKeyboardDirectOutbox(
  deps?: OutboxDeps,
  isActive: () => boolean = () => true,
): Promise<OutboxResult> {
  if (!deps && Platform.OS === 'ios') {
    await eraseVerifiedDirectOutbox();
  }
  deps ??= defaultOutboxDeps();
  const result: OutboxResult = { completed: 0, failed: 0, dropped: 0 };
  const { files } = deps;
  const userId = deps.userId();
  // Signed out: a record may be the next account's, so it waits.
  if (!files || !userId) return result;

  const mayWrite = (): boolean => isActive() && deps.userId() === userId;
  const pendingReconcile = deps.waitForAccountReconcile?.();
  if (pendingReconcile) {
    await pendingReconcile;
    if (!mayWrite()) return result;
  }
  const names = await files.list();
  const removeVerified = deps.removeVerified;
  // A job a legacy row or another take still owns stays whole and is judged again at the next drain.
  const removeJob = removeVerified
    ? (jobId: string): Promise<void> =>
        removeVerified(jobId).catch((error) => {
          if (__DEV__)
            console.warn('[keyboard-outbox] kept a recording another record owns:', error);
        })
    : (jobId: string): Promise<void> => removeOutboxJob(files, jobId);

  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const record = parseRecord(await files.read(name));
    if (!mayWrite()) break;
    if (!record || name !== `${record.jobId}.json`) continue;
    if (record.takeTracked) continue;
    // An admitted transfer may still answer even after its keyboard process disappears.
    if (
      record.status === 'pending' &&
      record.transferUncertain !== false &&
      record.transferUncertain != null
    ) {
      continue;
    }

    // A guest's takes join the account they sign in to, as the rest of their History does. An
    // account's wait while a guest uses the app, since it may sign in again.
    if (record.userId !== userId && record.userId !== KEYBOARD_BYOK_GUEST) {
      if (userId === KEYBOARD_BYOK_GUEST) continue;
      await removeJob(record.jobId);
      result.dropped += 1;
      continue;
    }

    if (record.userId !== userId) continue;
    // The keyboard may still send it when it next appears.
    if (record.status === 'pending' && deps.now() - record.startedAtMs < RESUME_WINDOW_MS) continue;

    // The keyboard removes these itself; one it was killed over is only leftover audio.
    if (isAssistantTake(record)) {
      await removeJob(record.jobId);
      result.dropped += 1;
      continue;
    }

    if (record.status === 'completed' && record.text && deps.migrateCompleted) {
      const migrated = deps.migrateCompleted(record.jobId, userId);
      if (!mayWrite()) break;
      if ((migrated === 'imported' || migrated === 'existing') && deps.saveMigrated) {
        const saved = await deps.saveMigrated(record.jobId, mayWrite);
        if (!mayWrite()) break;
        if (saved && migrated === 'imported') {
          deps.recordCompleted({
            captureId: record.jobId,
            words: countSpokenWords(record.originalText ?? record.text),
            occurredAt: record.completedAtMs ?? record.startedAtMs,
            provider: isLocalTake(record) ? 'local' : 'cloud',
          });
          result.completed += 1;
        }
      }
      continue;
    }

    const imported = await deps.hasTranscript(record.jobId);
    if (!mayWrite()) break;
    if (imported) {
      await removeJob(record.jobId);
      continue;
    }

    const provider: TranscriptionProvider =
      record.engine === 'openai' ? 'byok' : isLocalTake(record) ? 'local' : 'cloud';
    // Freeze the original provider/model for Retry. Only references, no key, in History.
    const providerRoute = (modelId: string, scope: 'dictation' | 'cleanup') => ({
      mode: 'providers' as const,
      scope,
      providerId: 'openai',
      modelId,
      endpoint: KEYBOARD_OPENAI_ENDPOINT,
      credentialRef: KEYBOARD_OPENAI_CREDENTIAL,
    });
    const byokRoutes =
      provider === 'byok'
        ? {
            ...(typeof record.openAIModel === 'string' && record.openAIModel.trim()
              ? { inferenceRoute: providerRoute(record.openAIModel, 'dictation') }
              : {}),
            ...(typeof record.openAICleanupModel === 'string' && record.openAICleanupModel.trim()
              ? { cleanupRoute: providerRoute(record.openAICleanupModel, 'cleanup') }
              : record.openAIAppleCleanup
                ? {
                    cleanupRoute: {
                      mode: 'local' as const,
                      scope: 'cleanup' as const,
                      modelId: 'apple-fm',
                    },
                  }
                : { cleanupUnavailable: CLEANUP_OFF }),
          }
        : {};
    if (record.status === 'completed' && record.text) {
      const occurredAt = record.completedAtMs ?? record.startedAtMs;
      const spokenDurationMs = normalizeSpokenDurationMs(record.durationMs);
      await deps.addTranscript(
        {
          id: record.jobId,
          jobId: record.jobId,
          text: record.text,
          originalText: record.originalText ?? record.text,
          provider,
          ...byokRoutes,
          ...(provider === 'local' ? { localOnly: true } : {}),
          requestContext: 'keyboard',
          keyboardTone: (record.tone ?? 'default') as KeyboardTone,
          ...(provider === 'cloud' && runRecord(record) ? { run: runRecord(record) } : {}),
          translatedTo: record.translatedTo ?? undefined,
          cleanupWarning:
            record.translationFailed && record.translationTarget
              ? translationFailureReason(record.translationTarget)
              : openAICleanupFailed(record)
                ? 'Cleanup failed. Your raw transcript is saved.'
                : undefined,
          duration: durationSeconds(record),
          ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
          createdAt: occurredAt,
        },
        mayWrite,
      );
      if (!mayWrite()) break;
      // Words dictated as a guest before sign-up never count toward the signed-in account's funnel.
      if (record.userId !== KEYBOARD_BYOK_GUEST) {
        deps.recordCompleted({
          captureId: record.jobId,
          words: countSpokenWords(record.originalText ?? record.text),
          occurredAt,
          provider,
        });
      }
      // This job's files are the recording's last copy once they are removed below.
      const audioName = ['m4a', 'wav']
        .map((suffix) => `${record.jobId}.${suffix}`)
        .find((candidate) => names.includes(candidate));
      if (audioName && deps.keepSource) {
        await deps
          .keepSource({
            jobId: record.jobId,
            uri: files.uri(audioName),
            name: audioName,
            mayKeep: mayWrite,
          })
          .catch(() => undefined);
        if (!mayWrite()) break;
      }
      await removeJob(record.jobId);
      result.completed += 1;
      continue;
    }

    // Failed, or pending past the keyboard's window: a row the user can retry, if the audio is
    // there. A keyboard killed before encoding left only its raw take, which becomes a WAV.
    const audio = await retryableAudio(record.jobId, files, deps);
    if (!mayWrite()) break;
    if (audio === 'retry') continue;
    if (!audio) {
      await removeJob(record.jobId);
      result.dropped += 1;
      continue;
    }
    const failedSpokenDurationMs =
      normalizeSpokenDurationMs(record.durationMs) ??
      normalizeSpokenDurationMs(audio.duration ? audio.duration * 1000 : undefined);
    const keyboardStyleRule = styleRuleFromRecord(record, deps.resolveStyleRule);
    await deps.addFailedTranscript(
      {
        id: record.jobId,
        jobId: record.jobId,
        audioUrl: files.uri(audio.name),
        audioFileName: audio.name,
        audioMimeType: audio.mimeType,
        duration: durationSeconds(record) ?? audio.duration,
        ...(failedSpokenDurationMs !== undefined
          ? { spokenDurationMs: failedSpokenDurationMs }
          : {}),
        provider,
        ...byokRoutes,
        ...(provider === 'local' ? { localOnly: true } : {}),
        requestContext: 'keyboard',
        keyboardTone:
          record.styleRule || record.styleRuleId
            ? 'default'
            : ((record.tone ?? 'default') as KeyboardTone),
        ...(keyboardStyleRule ? { keyboardStyleRule } : {}),
        // Nothing was translated yet: the target it was recorded with, so a retry translates it.
        // A Local take never has one (translating is a network request), so even a record that
        // claims a target retries on the device without it.
        translationTarget:
          provider === 'local' ? undefined : (record.translationTarget ?? undefined),
        errorMessage: FAILED_MESSAGE,
        createdAt: record.startedAtMs,
      },
      mayWrite,
    );
    if (!mayWrite()) break;
    await removeJob(record.jobId);
    result.failed += 1;
  }
  return result;
}

async function retryableAudio(
  jobId: string,
  files: OutboxFiles,
  deps: OutboxDeps,
): Promise<{ name: string; mimeType: string; duration?: number } | 'retry' | null> {
  const encoded = `${jobId}.m4a`;
  if (await files.size(encoded)) return { name: encoded, mimeType: 'audio/mp4' };
  const raw = `${jobId}.pcm`;
  const wav = `${jobId}.wav`;
  const rawBytes = await files.size(raw);
  if (!rawBytes) return null;
  if (!(await deps.wrapPcmAsWav(raw, wav))) return 'retry';
  return { name: wav, mimeType: 'audio/wav', duration: rawBytes / PCM_BYTES_PER_SECOND };
}

function directFolderPath(): string | null {
  const container = AppGroupStorage.getAppGroupContainerPath();
  return container ? `${container.replace(/\/$/, '')}/${KEYBOARD_DIRECT_FOLDER}` : null;
}

function appGroupFiles(): OutboxFiles | null {
  const path = directFolderPath();
  if (!path) return null;
  const folder = `file://${path}/`;
  return {
    list: async () => {
      try {
        return await FileSystem.readDirectoryAsync(folder);
      } catch (error) {
        const info = await FileSystem.getInfoAsync(folder);
        if (!info.exists) return [];
        throw error;
      }
    },
    read: (name) => FileSystem.readAsStringAsync(`${folder}${name}`).catch(() => null),
    size: async (name) => {
      const info = await FileSystem.getInfoAsync(`${folder}${name}`);
      return info.exists ? info.size : null;
    },
    remove: (name) => FileSystem.deleteAsync(`${folder}${name}`, { idempotent: true }),
    uri: (name) => `${folder}${name}`,
  };
}

function defaultOutboxDeps(): OutboxDeps {
  return {
    files: appGroupFiles(),
    ...(Platform.OS === 'ios' ? { removeVerified: eraseVerifiedDirectOutboxJob } : {}),
    now: () => Date.now(),
    userId: () => keyboardOpenAIOwner(useAuthStore.getState()) ?? null,
    migrateCompleted: (jobId, userId) =>
      AppGroupStorage.takeAuthority.migrateLegacyDirectWinner(jobId, userId),
    saveMigrated: async (jobId, mayWrite) => {
      const store = useTranscriptStore.getState();
      if (!store.isLoaded) await store.loadTranscripts();
      if (!mayWrite()) return false;
      const winner = AppGroupStorage.takeAuthority.readWinner(jobId);
      if (!winner) return false;
      if (winner.historyAcknowledged) {
        await releaseWinnerAudio(AppGroupStorage.takeAuthority, jobId, winner.version).catch(
          () => false,
        );
        return useTranscriptStore.getState().transcripts.some((row) => row.id === jobId);
      }
      return useTranscriptStore.getState().saveTakeWinner(jobId);
    },
    hasTranscript: async (jobId) => {
      const store = useTranscriptStore.getState();
      if (!store.isLoaded) await store.loadTranscripts();
      return useTranscriptStore
        .getState()
        .transcripts.some((transcript) => transcript.id === jobId || transcript.jobId === jobId);
    },
    addTranscript: (input, mayWrite) =>
      useTranscriptStore.getState().addTranscript(input, mayWrite),
    addFailedTranscript: (input, mayWrite) =>
      useTranscriptStore.getState().addFailedTranscript(input, { mayWrite, keepSourceAudio: true }),
    keepSource: async ({ jobId, uri, name, mayKeep }) => {
      if (!keepsSuccessfulAudio()) return;
      const epoch = keptAudioEpoch();
      await keepTakeAudio({
        id: jobId,
        sourceUri: uri,
        fileName: name,
        mayKeep: () => mayKeep() && keptAudioEpoch() === epoch,
      });
    },
    wrapPcmAsWav: async (pcmName, wavName) => {
      const path = directFolderPath();
      return path
        ? AppGroupStorage.wrapPcmAsWav(`${path}/${pcmName}`, `${path}/${wavName}`)
        : false;
    },
    resolveStyleRule: (ruleId) => {
      const { readConfiguredStyleRules } =
        require('@/lib/keyboardToneSync') as typeof import('@/lib/keyboardToneSync');
      return findActiveStyleRule(readConfiguredStyleRules(), ruleId);
    },
    waitForAccountReconcile: () => getPendingTranscriptReconcile?.() ?? null,
    recordCompleted: ({ captureId, words, occurredAt, provider }) =>
      recordDictationCompleted({
        context: captureDictationContext(),
        captureId,
        words,
        provider,
        source: 'keyboard',
        retranscribe: false,
        occurredAt,
      }),
  };
}

/**
 * Drops every dictation queued in the keyboard's direct outbox (and cancels any in-flight drain)
 * so cleared history cannot be restored later. Non-dictation files such as model logs stay put.
 */
export async function clearKeyboardDirectOutbox(files?: OutboxFiles | null): Promise<void> {
  clearGeneration += 1;
  if (Platform.OS === 'ios' && files === undefined) {
    await eraseVerifiedDirectOutbox();
    return;
  }
  files = files === undefined ? appGroupFiles() : files;
  if (!files) {
    if (Platform.OS === 'ios') throw new Error('The keyboard outbox is unavailable.');
    return;
  }
  const names = await files.list();
  const expectedAbsent = new Set<string>();
  let incomplete = false;
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const record = parseRecord(await files.read(name));
    if (!record || name !== `${record.jobId}.json`) {
      incomplete = true;
      continue;
    }
    expectedAbsent.add(name);
    for (const suffix of JOB_FILE_SUFFIXES) expectedAbsent.add(`${record.jobId}.${suffix}`);
    try {
      await removeOutboxJob(files, record.jobId, true);
    } catch {
      incomplete = true;
    }
  }
  if (
    names.some(
      (name) =>
        JOB_FILE_SUFFIXES.some((suffix) => name.endsWith(`.${suffix}`)) &&
        !expectedAbsent.has(name),
    )
  ) {
    incomplete = true;
  }
  const remaining = await files.list();
  if (incomplete || remaining.some((name) => expectedAbsent.has(name))) {
    throw new Error('The keyboard outbox could not be erased.');
  }
}

/** Drains at launch, whenever the app comes to the foreground, and when the account changes. */
export function startKeyboardDirectOutbox(): () => void {
  let lastUserId: string | null | undefined;
  let generation = 0;
  let stopped = false;
  let running = false;
  let pending = false;

  const drainOnce = (): void => {
    if (stopped) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    pending = false;
    const started = generation;
    const clearStarted = clearGeneration;
    void drainKeyboardDirectOutbox(
      undefined,
      () => !stopped && generation === started && clearGeneration === clearStarted,
    )
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (pending) drainOnce();
      });
  };

  const onAuth = (): void => {
    const userId = keyboardOpenAIOwner(useAuthStore.getState());
    if (userId === undefined || userId === lastUserId) return;
    lastUserId = userId;
    generation += 1;
    if (userId) drainOnce();
  };
  onAuth();
  const unsubscribe = useAuthStore.subscribe(onAuth);
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') drainOnce();
  });
  return () => {
    stopped = true;
    unsubscribe();
    appState.remove();
  };
}
