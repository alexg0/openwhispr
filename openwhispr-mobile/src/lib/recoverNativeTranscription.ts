import { Buffer } from 'buffer';
import type { TakeRecoveryAttempt } from '../../modules/app-group-storage/src';

export interface RecoveredNativeTranscription {
  text: string;
  originalText: string;
  fusedCleanup: boolean;
  cleanupApplied: boolean;
  processingMs?: number;
  cleanupMs?: number;
  duration?: number;
}

function finiteTime(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0,
  );
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string');
}

export function recoveryTransferIds(attempt: TakeRecoveryAttempt): string[] | null {
  if (!attempt.expectedUnits?.length) return null;
  const selected = attempt.expectedUnits.map((unit) =>
    attempt.transfers.filter((transfer) => transfer.unit === unit).at(-1),
  );
  if (selected.some((transfer) => !transfer?.completed || !transfer.purpose)) return null;
  return selected.map((transfer) => transfer!.transferId);
}

export function recoverNativeTranscription(
  takeId: string,
  attempt: TakeRecoveryAttempt,
  readCompletion: (takeId: string, ordinal: number, transferId: string) => string | null,
  classify: (takeId: string, ordinal: number) => string,
): RecoveredNativeTranscription | null {
  if (classify(takeId, attempt.ordinal) !== 'needsProcessing') return null;
  if (!attempt.expectedUnits?.length || !['cloud', 'byok'].includes(attempt.provider ?? ''))
    return null;
  const transferIds = recoveryTransferIds(attempt);
  if (!transferIds) return null;
  const selected = transferIds.map((id) =>
    attempt.transfers.find((transfer) => transfer.transferId === id),
  );
  const purpose = selected[0]?.purpose;
  if (
    selected.some((transfer) => transfer?.purpose !== purpose) ||
    (attempt.provider === 'cloud' && purpose !== 'cloudTranscribe' && purpose !== 'cloudFused') ||
    (attempt.provider === 'byok' && purpose !== 'providerTranscribe') ||
    ((purpose === 'cloudFused' || purpose === 'providerTranscribe') &&
      (attempt.expectedUnits.length !== 1 || attempt.expectedUnits[0] !== 'whole'))
  )
    return null;

  const responses: Record<string, unknown>[] = [];
  for (const transfer of selected) {
    if (!transfer) return null;
    const raw = readCompletion(takeId, attempt.ordinal, transfer.transferId);
    if (!raw) return null;
    try {
      const completion = object(JSON.parse(raw));
      if (!completion) return null;
      let body: string;
      if (attempt.provider === 'cloud') {
        if (
          completion.errorDomain != null ||
          completion.errorCode != null ||
          typeof completion.body !== 'string'
        )
          return null;
        const bytes = Buffer.from(completion.body, 'base64');
        if (bytes.toString('base64') !== completion.body) return null;
        body = bytes.toString('utf8');
        if (!Buffer.from(body, 'utf8').equals(bytes)) return null;
        if (completion.status === 422 && /NO_SPEECH_DETECTED|no speech/i.test(body)) {
          responses.push({ text: '' });
          continue;
        }
        if (completion.status !== 200) return null;
      } else {
        if (
          completion.version !== 1 ||
          typeof completion.status !== 'number' ||
          completion.status < 200 ||
          completion.status >= 300 ||
          completion.status === 204 ||
          completion.status === 205 ||
          completion.errorCode != null ||
          typeof completion.body !== 'string'
        )
          return null;
        body = completion.body;
      }
      const response = object(JSON.parse(body));
      if (!response) return null;
      responses.push(response);
    } catch {
      return null;
    }
  }

  if (purpose === 'cloudFused') {
    const response = responses[0];
    const originalText = text(
      response.originalText,
      response.original_text,
      response.rawText,
      response.raw_text,
      response.rawTranscript,
      response.raw_transcript,
    );
    const finalText = text(
      response.text,
      response.cleanedText,
      response.cleaned_text,
      response.transcript,
      originalText,
    );
    if (!originalText || !finalText) return null;
    return {
      text: finalText,
      originalText,
      fusedCleanup: true,
      cleanupApplied:
        typeof response.cleanupApplied === 'boolean'
          ? response.cleanupApplied
          : response.cleanup_applied === true,
      processingMs: finiteTime(
        response.processingMs,
        response.processing_ms,
        response.transcriptionMs,
        response.transcription_ms,
        response.sttProcessingMs,
        response.stt_processing_ms,
      ),
      cleanupMs: finiteTime(
        response.cleanupMs,
        response.cleanup_ms,
        response.reasoningMs,
        response.reasoning_ms,
      ),
    };
  }
  const wholeCloud = purpose === 'cloudTranscribe' && attempt.expectedUnits[0] === 'whole';
  const texts = responses.map((response) =>
    wholeCloud
      ? text(
          response.text,
          response.cleanedText,
          response.cleaned_text,
          response.transcript,
          response.originalText,
          response.original_text,
          response.rawText,
          response.raw_text,
          response.rawTranscript,
          response.raw_transcript,
        )
      : response.text,
  );
  if (texts.some((value) => typeof value !== 'string')) return null;
  const transcript =
    purpose === 'providerTranscribe'
      ? (texts[0] as string).trim()
      : attempt.expectedUnits.length === 1 && attempt.expectedUnits[0] === 'whole'
        ? (texts[0] as string)
        : (texts as string[]).join(' ').replace(/\s+/g, ' ').trim();
  if (!transcript.trim()) return null;
  const first = responses[0];
  return {
    text: transcript,
    originalText: transcript,
    fusedCleanup: false,
    cleanupApplied: false,
    ...(purpose === 'providerTranscribe' && finiteTime(first.duration) !== undefined
      ? { duration: finiteTime(first.duration) }
      : {}),
    ...(wholeCloud
      ? {
          processingMs: finiteTime(
            first.processingMs,
            first.processing_ms,
            first.transcriptionMs,
            first.transcription_ms,
            first.sttProcessingMs,
            first.stt_processing_ms,
          ),
        }
      : {}),
  };
}
