import type { TakeAttemptProvider, TakeWinner } from '../../modules/app-group-storage/src';
import type { NativeTakeContext } from '@/lib/nativeKeyboardContext';
import type { DictationProcessingResult } from '@/lib/transcribeAndCleanup';
import type { TranscriptionRequest, Transcript } from '@/types';
import { isOfflineProfile } from './dictationProfiles';
import { recordNativeSuccess, type NativeSuccessAuthority } from './recordNativeSuccess';
import { releaseWinnerAudio } from './releaseWinnerAudio';
import type { VerifiedAudioErasure } from './releaseVerifiedTakeAudio';

interface Authority extends NativeSuccessAuthority {
  readContext(id: string): string | null;
  readAudio(id: string): string | null;
  registerRetry(id: string): number;
  registerRetryWithContext?(id: string, context: string): number;
  bindProvider(id: string, ordinal: number, provider: TakeAttemptProvider): void;
  classifyCloud(id: string, ordinal: number): string;
  classifyProvider(id: string, ordinal: number): string;
  readWinner(id: string): TakeWinner | null;
  beginVerifiedAudioErasure: VerifiedAudioErasure['beginVerifiedAudioErasure'];
  finishVerifiedAudioErasure: VerifiedAudioErasure['finishVerifiedAudioErasure'];
}

type Identity = { userId: string; isAnonymous: boolean } | null;

export async function retryNativeKeyboardTake(input: {
  row: Transcript;
  authority: Authority;
  decodeContext: (value: string) => NativeTakeContext;
  identity: Identity;
  initialized: boolean;
  localOnlyMode: boolean;
  cloudFallback?: NativeTakeContext;
  process: (request: TranscriptionRequest) => Promise<DictationProcessingResult>;
  saveWinner: (id: string) => Promise<boolean>;
  stillWanted?: () => boolean;
}): Promise<'saved' | 'waiting' | 'silent'> {
  const { row, authority } = input;
  const rawContext = authority.readContext(row.id);
  if (!rawContext) throw new Error('The original recording settings are unavailable.');
  const original = input.decodeContext(rawContext);
  // A retry runs the take's pinned context: its saved profile, never the one active now. Only an
  // approved Cloud fallback, which has its own consent, may replace the route.
  const context: NativeTakeContext = input.cloudFallback ?? original;
  const captured = original.usageIdentity;
  if (
    input.cloudFallback &&
    (original.source === 'keyboard' ||
      original.route.provider !== 'local' ||
      context.source !== original.source ||
      context.route.provider !== 'cloud' ||
      context.profile !== undefined ||
      context.cloudFallbackConsent !== true ||
      context.usageIdentity?.userId !== captured?.userId ||
      context.usageIdentity?.isAnonymous !== captured?.isAnonymous ||
      context.usageId !== original.usageId)
  )
    throw new Error('The approved Cloud fallback settings are unavailable.');
  if (
    !input.initialized ||
    captured?.userId !== input.identity?.userId ||
    captured?.isAnonymous !== input.identity?.isAnonymous
  )
    throw new Error('Sign in with the account that recorded this take to retry it.');
  const provider = context.route.provider;
  if (input.localOnlyMode && provider !== 'local' && !input.cloudFallback)
    throw new Error('Change Dictation from On-Device to retry the original remote route.');
  const audioUri = authority.readAudio(row.id);
  if (!audioUri || (row.audioUrl && audioUri !== row.audioUrl))
    throw new Error('The original recording is unavailable.');

  // A deleted row must not register an attempt: the authority would let it send.
  const deleted = (): Error => new Error('This recording was deleted.');
  if (input.stillWanted && !input.stillWanted()) throw deleted();
  let ordinal: number | undefined;
  try {
    ordinal = input.cloudFallback
      ? authority.registerRetryWithContext?.(row.id, JSON.stringify(context))
      : authority.registerRetry(row.id);
  } catch {
    // The authority refuses a second send while an earlier attempt may still be answered.
    throw new Error(
      'An earlier attempt has not been confirmed as failed yet. Its result will be recovered without sending the recording again.',
    );
  }
  if (ordinal === undefined) throw new Error('The retry settings could not be saved.');
  authority.bindProvider(row.id, ordinal, provider);
  if (input.stillWanted && !input.stillWanted()) throw deleted();
  let processed: DictationProcessingResult;
  try {
    processed = await input.process({
      audioUri,
      provider,
      inferenceRoute: context.route.inferenceRoute,
      cleanupRoute: context.route.cleanupRoute,
      cleanupUnavailable: context.route.cleanupUnavailable,
      language: context.language ?? undefined,
      fileName: row.audioFileName,
      mimeType: row.audioMimeType,
      jobId: row.id,
      clientTranscriptionId: context.usageId ?? row.id,
      guardedTake: { takeId: row.id, attempt: ordinal, usageIdentity: captured },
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
    });
  } catch (error) {
    const silence =
      provider === 'cloud'
        ? authority.classifyCloud(row.id, ordinal)
        : provider === 'byok'
          ? authority.classifyProvider(row.id, ordinal)
          : 'failure';
    if (silence !== 'silence' && silence !== 'failure') throw error;
    authority.recordVerdict(row.id, ordinal, { kind: silence });
    const winner = authority.readWinner(row.id);
    if (!winner) {
      if (silence === 'failure') throw error;
      return 'waiting';
    }
    if (winner.silent) {
      await releaseWinnerAudio(authority, row.id, winner.version).catch(() => false);
      return 'silent';
    }
    if (!(await input.saveWinner(row.id)))
      throw new Error('The winning take is not saved in History.');
    return 'saved';
  }

  if (!processed.originalText.trim()) throw new Error('The take has no confirmed transcript.');
  const result: Transcript = {
    ...row,
    takeTracked: true,
    ...(isOfflineProfile(context.profile) ? { localOnly: true } : {}),
    text: processed.text,
    originalText: processed.originalText,
    run: processed.transcription.run,
    duration: processed.transcription.duration,
    provider: processed.transcription.provider,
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
  recordNativeSuccess(authority, result, ordinal, processed.transcription.guardedTransferIds);
  const winner = authority.readWinner(row.id);
  if (!winner) return 'waiting';
  if (winner.silent) {
    await releaseWinnerAudio(authority, row.id, winner.version).catch(() => false);
    return 'silent';
  }
  if (!(await input.saveWinner(row.id)))
    throw new Error('The winning take is not saved in History.');
  return 'saved';
}
