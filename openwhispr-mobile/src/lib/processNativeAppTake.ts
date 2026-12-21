import type { NativeTakeContext } from './nativeKeyboardContext';
import type { DictationProcessingResult } from './transcribeAndCleanup';
import { settleAppTake } from './settleAppTake';
import { releaseWinnerAudio } from './releaseWinnerAudio';
import type { VerifiedAudioErasure } from './releaseVerifiedTakeAudio';
import type { NativeSuccessAuthority } from './recordNativeSuccess';
import type { TakeAttemptProvider, TakeWinner } from '../../modules/app-group-storage/src';
import type { Transcript, TranscriptionRequest } from '@/types';
import { canFallBack, classifyFailure, fallbackReason } from './profileFallback';

interface Authority extends NativeSuccessAuthority {
  retainAudio(
    id: string,
    source: string,
    extension: string,
    preserveSource?: boolean,
  ): Promise<string>;
  registerRetry(id: string): number;
  bindProvider(id: string, ordinal: number, provider: TakeAttemptProvider): void;
  classifyCloud(id: string, ordinal: number): string;
  classifyProvider(id: string, ordinal: number): string;
  readWinner(id: string): TakeWinner | null;
  beginVerifiedAudioErasure: VerifiedAudioErasure['beginVerifiedAudioErasure'];
  finishVerifiedAudioErasure: VerifiedAudioErasure['finishVerifiedAudioErasure'];
  copyAppInitial(id: string, version: string): Promise<boolean>;
  claimAppDelivery(id: string, version: string): string | null;
}

export async function processNativeAppTake(input: {
  id: string;
  context: NativeTakeContext;
  fileUri: string;
  fileName?: string;
  mimeType?: string;
  duration?: number;
  authority: Authority;
  analyze: (uri: string) => Promise<{ noSpeechLikely: boolean } | null>;
  process: (request: TranscriptionRequest) => Promise<DictationProcessingResult>;
  saveWinner: (id: string) => Promise<boolean>;
  onFailed: (
    row: Transcript & { audioUrl: string; errorMessage: string },
    mayWrite: () => boolean,
  ) => Promise<void>;
  isCurrent: () => boolean;
  mayWrite: () => boolean;
  delivery: 'copy' | 'insert';
  insert: (text: string) => void;
}): Promise<'waiting' | 'saved' | 'delivered' | 'silent'> {
  const { id, context, authority } = input;
  if (context.source === 'keyboard') throw new Error('The take is not an app or file upload.');
  const ext = input.fileName?.split('.').pop()?.toLowerCase() || 'm4a';
  const audioUrl = await authority.retainAudio(id, input.fileUri, ext, context.source === 'upload');
  const provider = context.route.provider;
  authority.bindProvider(id, 0, provider);
  const speech = await input.analyze(input.fileUri);
  if (speech?.noSpeechLikely && provider === 'local') {
    authority.recordVerdict(id, 0, { kind: 'silence' });
    const winner = authority.readWinner(id);
    if (winner?.silent) await releaseWinnerAudio(authority, id, winner.version).catch(() => false);
    return winner?.silent ? 'silent' : 'waiting';
  }
  const requestContext = context.source === 'upload' ? 'file' : 'recording';
  const request: TranscriptionRequest = {
    audioUri: audioUrl,
    provider,
    inferenceRoute: context.route.inferenceRoute,
    cleanupRoute: context.route.cleanupRoute,
    cleanupUnavailable: context.route.cleanupUnavailable,
    language: context.language ?? undefined,
    fileName: input.fileName,
    mimeType: input.mimeType,
    requestContext,
    purpose: context.source === 'upload' ? 'upload' : 'dictation',
    jobId: id,
    clientTranscriptionId: `${context.source === 'upload' ? 'file' : 'recording'}-${id}`,
    localModel: context.localModel,
    cleanupEnabled: context.cleanupEnabled,
    ...(context.profile ? { profile: context.profile } : {}),
    guardedTake: { takeId: id, attempt: 0, usageIdentity: context.usageIdentity },
  };
  let result: DictationProcessingResult;
  let ordinal = 0;
  try {
    try {
      result = await input.process(request);
    } catch (error) {
      // Automatic: a failure Offline can answer ends the online attempt and starts a new local one
      // under the authority, so the first attempt can't stay pending and block the winner.
      const fallback = context.profile?.fallback;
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
      ordinal = authority.registerRetry(id);
      authority.bindProvider(id, ordinal, 'local');
      result = await input.process({
        ...request,
        provider: 'local',
        inferenceRoute: undefined,
        localModel: fallback.localModel,
        guardedTake: { takeId: id, attempt: ordinal, usageIdentity: context.usageIdentity },
        speechFallbackReason: fallbackReason(kind),
      });
    }
  } catch (error) {
    const attemptProvider = ordinal === 0 ? provider : 'local';
    const disposition =
      attemptProvider === 'cloud'
        ? authority.classifyCloud(id, ordinal)
        : attemptProvider === 'byok'
          ? authority.classifyProvider(id, ordinal)
          : 'failure';
    if (disposition === 'silence' || disposition === 'failure') {
      authority.recordVerdict(id, ordinal, { kind: disposition });
      const winner = authority.readWinner(id);
      if (winner?.silent) {
        await releaseWinnerAudio(authority, id, winner.version).catch(() => false);
        return 'silent';
      }
    }
    const timestamp = Number(id.split('-')[0]);
    const failed: Transcript & { audioUrl: string; errorMessage: string } = {
      id,
      jobId: id,
      takeTracked: true,
      text: '',
      status: 'failed',
      provider,
      localOnly: provider === 'local',
      inferenceRoute: context.route.inferenceRoute,
      cleanupRoute: context.route.cleanupRoute,
      cleanupUnavailable: context.route.cleanupUnavailable,
      requestContext,
      audioUrl,
      audioFileName: input.fileName,
      audioMimeType: input.mimeType,
      createdAt: timestamp,
      updatedAt: timestamp,
      errorMessage: error instanceof Error ? error.message : 'Transcription failed.',
    };
    if (input.mayWrite()) await input.onFailed(failed, input.mayWrite);
    throw error;
  }
  if (!input.mayWrite()) throw new Error('The take is no longer available for settlement.');
  if (!result.originalText.trim() || !result.text.trim())
    throw new Error('The take has no confirmed transcript.');
  const createdAt = Number(id.split('-')[0]);
  const row: Transcript = {
    id,
    jobId: id,
    takeTracked: true,
    text: result.text,
    originalText: result.originalText,
    run: result.transcription.run,
    duration: result.transcription.duration,
    provider: result.transcription.provider,
    localOnly: provider === 'local',
    audioFileName: input.fileName,
    audioMimeType: input.mimeType,
    inferenceRoute: result.transcription.inferenceRoute,
    cleanupRoute: result.transcription.cleanupRoute,
    cleanupUnavailable: result.transcription.cleanupUnavailable,
    cleanupWarning: result.transcription.cleanupWarning,
    requestContext,
    createdAt,
    updatedAt: Date.now(),
    status: 'completed',
  };
  return settleAppTake({
    authority,
    row,
    ordinal,
    transferIds: result.transcription.guardedTransferIds,
    saveWinner: input.saveWinner,
    isCurrent: input.isCurrent,
    delivery: input.delivery,
    insert: input.insert,
  });
}
