import type { TakeRecoveryAttempt, TakeWinner } from '../../modules/app-group-storage/src';
import { decodeNativeTakeContext } from './nativeKeyboardContext';
import { recoverNativeTranscription, recoveryTransferIds } from './recoverNativeTranscription';
import type {
  DictationProcessingLifecycle,
  DictationProcessingResult,
} from './transcribeAndCleanup';
import type { Transcript, TranscriptionRequest, TranscriptionResponse } from '@/types';

type Identity = { userId: string; isAnonymous: boolean } | null;

interface RecoveryAuthority {
  readContext(id: string): string | null;
  listRecoveryAttempts(id: string): TakeRecoveryAttempt[];
  readCompletion(id: string, ordinal: number, transferId: string): string | null;
  classifyCloud(id: string, ordinal: number): string;
  classifyProvider(id: string, ordinal: number): string;
  recordRecoveredSuccess(
    id: string,
    ordinal: number,
    transferIds: string[],
    payload: string,
  ): number | null;
  readWinner(id: string): TakeWinner | null;
}

export async function settleRecoveredTake(input: {
  row: Transcript;
  ordinal: number;
  authority: RecoveryAuthority;
  currentIdentity: () => { initialized: boolean; identity: Identity; localOnlyMode: boolean };
  finish: (
    request: TranscriptionRequest,
    recovered: { transcription: TranscriptionResponse; fusedCleanup: boolean },
    lifecycle: DictationProcessingLifecycle,
  ) => Promise<DictationProcessingResult>;
  saveWinner: (id: string) => Promise<boolean>;
  /** False once whatever the take belongs to is gone; the cleanup pass then never starts. */
  mayFinish?: () => boolean;
}): Promise<'saved' | 'waiting'> {
  const { row, authority } = input;
  const rawContext = authority.readContext(row.id);
  if (!rawContext) return 'waiting';
  const original = decodeNativeTakeContext(rawContext);
  const initialIdentity = input.currentIdentity();
  if (
    !initialIdentity.initialized ||
    original.usageIdentity?.userId !== initialIdentity.identity?.userId ||
    original.usageIdentity?.isAnonymous !== initialIdentity.identity?.isAnonymous ||
    (initialIdentity.localOnlyMode && original.route.provider !== 'local')
  )
    return 'waiting';
  const attempt = authority
    .listRecoveryAttempts(row.id)
    .find((item) => item.ordinal === input.ordinal);
  if (!attempt) return 'waiting';
  const context = attempt.context ? decodeNativeTakeContext(attempt.context) : original;
  if (
    attempt.context &&
    (original.source === 'keyboard' ||
      original.route.provider !== 'local' ||
      context.source !== original.source ||
      context.route.provider !== 'cloud' ||
      context.profile !== undefined ||
      context.cloudFallbackConsent !== true ||
      context.usageIdentity?.userId !== original.usageIdentity?.userId ||
      context.usageIdentity?.isAnonymous !== original.usageIdentity?.isAnonymous)
  )
    return 'waiting';
  const sameIdentity = () => {
    const current = input.currentIdentity();
    return (
      current.initialized &&
      (!current.localOnlyMode || context.cloudFallbackConsent === true) &&
      context.usageIdentity?.userId === current.identity?.userId &&
      context.usageIdentity?.isAnonymous === current.identity?.isAnonymous
    );
  };
  if (!sameIdentity() || context.route.provider === 'local') return 'waiting';
  if (attempt.provider !== context.route.provider) return 'waiting';
  const ids = recoveryTransferIds(attempt);
  if (!ids) return 'waiting';
  const recovered = recoverNativeTranscription(
    row.id,
    attempt,
    (id, ordinal, transfer) => authority.readCompletion(id, ordinal, transfer),
    (id, ordinal) =>
      attempt.provider === 'cloud'
        ? authority.classifyCloud(id, ordinal)
        : authority.classifyProvider(id, ordinal),
  );
  if (!recovered || !sameIdentity()) return 'waiting';
  const request: TranscriptionRequest = {
    audioUri: row.audioUrl ?? '',
    provider: context.route.provider,
    inferenceRoute: context.route.inferenceRoute,
    cleanupRoute: context.route.cleanupRoute,
    cleanupUnavailable: context.route.cleanupUnavailable,
    language: context.language ?? undefined,
    fileName: row.audioFileName,
    mimeType: row.audioMimeType,
    jobId: row.id,
    guardedTake: { takeId: row.id, attempt: attempt.ordinal, usageIdentity: context.usageIdentity },
    requestContext:
      context.source === 'upload' ? 'file' : context.source === 'app' ? 'recording' : 'keyboard',
    purpose: context.source === 'upload' ? 'upload' : 'dictation',
    localModel: context.localModel,
    cleanupEnabled: context.cleanupEnabled,
    // The options the take was captured with, so a retry or recovery never runs a different prompt.
    ...(context.profile ? { profile: context.profile } : {}),
    keyboardTone: context.source === 'keyboard' ? context.tone : undefined,
    translationTarget:
      context.source === 'keyboard' ? (context.translationTarget ?? undefined) : undefined,
  };
  const transcription: TranscriptionResponse = {
    text: recovered.text,
    originalText: recovered.originalText,
    provider: context.route.provider,
    duration: recovered.duration ?? row.duration ?? 0,
    inferenceRoute: context.route.inferenceRoute,
    cleanupRoute: context.route.cleanupRoute,
    cleanupUnavailable: context.route.cleanupUnavailable,
    cleanupApplied: recovered.cleanupApplied,
    fusedCleanup: recovered.fusedCleanup,
    processingMs: recovered.processingMs,
    cleanupMs: recovered.cleanupMs,
  };
  const mayFinish = input.mayFinish ?? (() => true);
  if (!mayFinish()) return 'waiting';
  const processed = await input.finish(
    request,
    { transcription, fusedCleanup: recovered.fusedCleanup },
    { shouldCancel: () => !mayFinish() },
  );
  if (!sameIdentity() || !mayFinish()) return 'waiting';
  const completed: Transcript = {
    ...row,
    takeTracked: true,
    text: processed.text,
    originalText: processed.originalText,
    run: processed.transcription.run,
    duration: processed.transcription.duration,
    provider: processed.transcription.provider,
    localOnly: processed.transcription.provider === 'local',
    inferenceRoute: processed.transcription.inferenceRoute,
    cleanupRoute: processed.transcription.cleanupRoute,
    cleanupUnavailable: processed.transcription.cleanupUnavailable,
    cleanupWarning: processed.transcription.cleanupWarning,
    translatedTo: processed.translatedTo,
    translationTarget: undefined,
    audioUrl: undefined,
    status: 'completed',
    errorMessage: undefined,
    updatedAt: Date.now(),
  };
  authority.recordRecoveredSuccess(row.id, attempt.ordinal, ids, JSON.stringify(completed));
  const winner = authority.readWinner(row.id);
  if (!winner || winner.silent) return 'waiting';
  return (await input.saveWinner(row.id)) ? 'saved' : 'waiting';
}
