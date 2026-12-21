import { withActiveProviderJob } from './providerJobActivity';
import { snapshotTextInference } from './inferenceRouting';
import {
  TranscriptionService,
  isLocalModelMissingError,
} from '@/services/transcription/TranscriptionService';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { getActiveCustomCleanupPrompt } from '@/store/useCustomPromptsStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import { useSnippetsStore } from '@/store/useSnippetsStore';
import { requiresRealAccount } from './accountAccess';
import { cleanupRunsOnDevice } from './aiWorkflows';
import { cleanupTranscript } from './cleanupTranscript';
import { isDictationContext } from './dictationHints';
import { applyStyleRuleToRequest, resolveCleanupStyleForKeyboard } from './keyboardStyleRules';
import {
  isTranslationApplicable,
  shouldTranslate,
  withTranslationWarning,
} from './keyboardTranslation';
import { isLocalCleanupOptionKey } from './localCleanupCatalog';
import { isNoSpeechError } from './permissions';
import { resolveLocalCleanupChoice } from '@/services/reasoning/LocalCleanupModelService';
import { withRetry, type RetryOptions } from './retry';
import { expandSnippets } from './snippets';
import { translateTranscript } from './translateTranscript';
import { isUsageLimitError } from './usageLimitError';
import type {
  KeyboardTone,
  RunRecord,
  RunStage,
  TranscriptionRequest,
  TranscriptionResponse,
} from '@/types';

type ProcessingStage = 'transcribing' | 'cleaning' | 'translating';

export interface DictationProcessingLifecycle {
  onStage?: (stage: ProcessingStage, details?: { fusedCleanup?: boolean }) => void;
  onTranscribeDone?: (result: TranscriptionResponse) => void;
  onCleanupDone?: (result: TranscriptionResponse) => void;
  onRawTranscript?: (text: string, result: TranscriptionResponse) => void;
  onFusedCleanupFallback?: (error: unknown) => void;
  // Polled after transcription completes, before the cleanup pass.
  // When it returns true the cleanup call is skipped and the raw transcript is
  // returned — the caller discards it. Lets a keyboard cancel avoid paying for
  // cleanup of a result the user already abandoned.
  shouldCancel?: () => boolean;
}

export interface DictationProcessingResult {
  text: string;
  originalText: string;
  transcription: TranscriptionResponse;
  cleanupApplied: boolean;
  fusedCleanup: boolean;
  translatedTo?: string;
}

// The transcript before any cleanup pass: returned for local/private transcripts
// that no chosen cleanup will clean, and when a cancel short-circuits cleanup.
function rawTranscriptResult(transcription: TranscriptionResponse): DictationProcessingResult {
  const originalText = transcription.originalText || transcription.text;
  return {
    text: originalText,
    originalText,
    transcription,
    cleanupApplied: false,
    fusedCleanup: false,
  };
}

// The pinned route decides where cleanup runs: a local job pins a local one unless the mode saved
// for cleanup, or Local Mode's Cloud default, sends it off this iPhone (snapshotTextInference).
// Whether a pinned On-Device cleanup still runs is read live. Apart from a saved On-Device
// cleanup, the local route is pinned only without an account, so it is read as one.
function cleansLocalTranscript(request: TranscriptionRequest): boolean {
  if (!request.cleanupRoute) return false;
  if (request.cleanupRoute.mode !== 'local') return true;
  return cleanupRunsOnDevice(
    useConfigStore.getState().config,
    useProcessingModeStore.getState().activeMode,
    'none',
  );
}

// Cleanup runs On-Device without the user having saved On-Device for it: unset or held on Cloud in
// Local Mode, or held there automatically (pinnedInference), which a dictation change keeps in any
// mode. When neither OpenWhispr Text Edit nor Apple Intelligence can run, AI Models already says
// that cleanup is skipped, so it is skipped quietly rather than warning on every transcript the
// user never asked to clean. The cached Apple Intelligence readiness outlives a fix in iOS
// Settings, so it is checked again before skipping.
async function skipsLocalModeCleanup(request: TranscriptionRequest): Promise<boolean> {
  if (request.cleanupRoute?.mode !== 'local') return false;
  const config = useConfigStore.getState().config;
  if (config?.inference?.cleanup?.mode === 'local' && !config.pinnedInference?.includes('cleanup'))
    return false;
  const picked = isLocalCleanupOptionKey(request.cleanupRoute.modelId)
    ? request.cleanupRoute.modelId
    : undefined;
  let { choice } = await resolveLocalCleanupChoice(picked);
  if (choice.engine === 'none') {
    ({ choice } = await resolveLocalCleanupChoice(picked, { refreshAppleReadiness: true }));
  }
  return choice.engine === 'none';
}

interface ResolvedDictationStyle {
  tone?: KeyboardTone;
  customStyle?: string;
  fromStyleRule?: boolean;
  cleanupLanguage?: string | null;
  skipCleanup: boolean;
}

// Tones and custom styles are a Cloud/BYOK cleanup option: On-Device cleanup never takes one,
// and in Private mode the keyboard offers none (isToneApplicable), so a tone or custom style
// picked earlier can't rewrite its dictations.
function cleanupStyleForRequest(
  request: TranscriptionRequest,
  resolved: ResolvedDictationStyle,
): {
  tone?: KeyboardTone;
  customStyle?: string;
  fromStyleRule?: boolean;
} {
  if (request.requestContext !== 'keyboard') return {};
  return resolveCleanupStyleForKeyboard(
    {
      cleanupMode: request.cleanupRoute?.mode,
      activeMode: useProcessingModeStore.getState().activeMode,
      cleanupEnabled: request.cleanupEnabled ?? useConfigStore.getState().config?.cleanupEnabled,
    },
    {
      keyboardTone: resolved.tone ?? request.keyboardTone,
      customStyle: resolved.customStyle,
      fromStyleRule: Boolean(resolved.fromStyleRule),
    },
  );
}

function effectiveRequestWithStyleRule(request: TranscriptionRequest): {
  request: TranscriptionRequest;
  style: ResolvedDictationStyle;
  /** True when `translationTarget` came from an explicit rule override (must still be applicability-checked). */
  ruleRequestedTranslation: boolean;
} {
  if (request.requestContext !== 'keyboard' || !request.keyboardStyleRule) {
    return {
      request,
      style: { skipCleanup: request.requestContext === 'keyboard' && request.keyboardTone === 'raw' },
      ruleRequestedTranslation: false,
    };
  }
  const applied = applyStyleRuleToRequest(
    {
      language: request.language,
      keyboardTone: request.keyboardTone,
      translationTarget: request.translationTarget,
      localOnly: Boolean(request.localOnly),
    },
    request.keyboardStyleRule,
  );
  const ruleTarget = request.keyboardStyleRule.overrides?.translationTarget;
  const ruleRequestedTranslation = Boolean(ruleTarget && ruleTarget !== 'off');
  return {
    request: {
      ...request,
      language: applied.language,
      languageOverride: applied.languageOverride,
      cleanupLanguage: applied.cleanupLanguage,
      keyboardTone: applied.keyboardTone,
      translationTarget: applied.translationTarget,
    },
    style: {
      tone: applied.keyboardTone,
      customStyle: applied.customStyle,
      fromStyleRule: applied.fromStyleRule,
      cleanupLanguage: applied.cleanupLanguage,
      skipCleanup: applied.skipCleanup,
    },
    ruleRequestedTranslation,
  };
}

function cleanupContextForRequest(
  requestContext: TranscriptionRequest['requestContext'],
): 'keyboard' | 'recording' | undefined {
  if (requestContext === 'keyboard') return 'keyboard';
  if (requestContext === 'recording') return 'recording';
  return undefined;
}

// A failed transcription is only worth retrying when the failure is transient:
// a dropped connection or a 5xx server blip. Deterministic failures — auth,
// oversized audio, rate limits (4xx), a missing on-device model, no speech, or
// the fused-cleanup-unavailable signal (which must fall back, not retry) — won't
// recover from a retry and have to surface immediately.
export function isRetryableTranscriptionError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return false;
  if (TranscriptionService.isFusedCleanupUnavailableError(error)) return false;
  if (isLocalModelMissingError(error)) return false;
  if (isNoSpeechError(error)) return false;
  if (isUsageLimitError(error)) return false;

  if (typeof error === 'object' && error !== null && 'retryable' in error) {
    const retryable = (error as { retryable?: unknown }).retryable;
    if (typeof retryable === 'boolean') return retryable;
  }

  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? (error as { status?: number }).status
      : undefined;
  if (status === undefined) return true; // network error, no HTTP response
  return status >= 500 && status !== 501; // 501 signals endpoint-unavailable, not transient
}

function transcriptionRetry(lifecycle: DictationProcessingLifecycle): RetryOptions {
  return {
    maxRetries: 2,
    initialDelay: 1000,
    // Stop the moment the user abandons the dictation; don't burn backoff time
    // retrying a result they've already cancelled.
    shouldRetry: (error) => !lifecycle.shouldCancel?.() && isRetryableTranscriptionError(error),
    onRetry: (attempt, error, delayMs) => {
      if (__DEV__) {
        console.warn(
          `[transcribeAndCleanup] transcription failed; retry ${attempt} in ${delayMs}ms`,
          error,
        );
      }
    },
  };
}

async function shouldAttemptFusedCloudCleanup(
  request: TranscriptionRequest,
  resolvedStyle: ResolvedDictationStyle,
): Promise<boolean> {
  if (resolvedStyle.skipCleanup) return false;
  if (
    (request.requestContext === 'keyboard' && request.keyboardTone === 'raw') ||
    request.provider !== 'cloud' ||
    request.cleanupRoute?.mode !== 'openwhispr' ||
    request.cleanupUnavailable
  ) {
    return false;
  }
  // A custom style rule or non-default keyboard tone must use the serial path: both are injected
  // via /api/reason, which only the serial cleanup pass calls. That endpoint refuses anonymous
  // sessions, so they keep the fused cleanup and go without the tone/style.
  const style = cleanupStyleForRequest(request, resolvedStyle);
  if (
    request.requestContext === 'keyboard' &&
    (style.customStyle || (style.tone && style.tone !== 'default')) &&
    !requiresRealAccount(useAuthStore.getState().user)
  ) {
    return false;
  }
  // Same for a custom cleanup prompt: it is injected via /api/reason, and the
  // fused /api/transcribe cleanup accepts flags only.
  if (getActiveCustomCleanupPrompt() !== undefined) {
    return false;
  }
  if (!TranscriptionService.canAttemptFusedCloudCleanup()) {
    return false;
  }

  const cfg = useConfigStore.getState().config;
  const cleanupEnabled = request.cleanupEnabled ?? cfg?.cleanupEnabled ?? true;
  if (!cleanupEnabled) {
    return false;
  }

  // Large/undecodable audio is uploaded as chunks, which the fused
  // transcribe+clean endpoint can't process (cleanup needs the full
  // transcript). Fall back to serial transcribe (chunked) + a separate cleanup
  // pass on the stitched text.
  if (await TranscriptionService.requestNeedsChunking(request)) {
    return false;
  }

  return true;
}

function validTime(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function knownModel(model: string | undefined): string | undefined {
  return model && model !== 'unknown' ? model : undefined;
}

function speechModel(transcription: TranscriptionResponse): string | undefined {
  if (transcription.provider === 'byok') return knownModel(transcription.inferenceRoute?.modelId);
  if (transcription.provider === 'local') return knownModel(transcription.endpoint);
  return undefined;
}

function addFallback(run: RunRecord, stage: RunStage, reason: string): void {
  (run.fallbacks ??= []).push({ stage, reason });
}

async function runSerialTranscribeAndCleanup(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  resolvedStyle: ResolvedDictationStyle = { skipCleanup: false },
): Promise<DictationProcessingResult> {
  lifecycle.onStage?.('transcribing', { fusedCleanup: false });
  const startedAt = Date.now();
  const transcription = await withRetry(
    () => TranscriptionService.transcribe(request),
    transcriptionRetry(lifecycle),
  );
  run.transcribeMs = validTime(transcription.processingMs) ?? Date.now() - startedAt;
  run.speechModel = speechModel(transcription);
  lifecycle.onTranscribeDone?.(transcription);
  return finishSerialTranscription(request, lifecycle, run, transcription);
}

async function finishSerialTranscription(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  transcription: TranscriptionResponse,
): Promise<DictationProcessingResult> {
  const originalText = transcription.text;
  lifecycle.onRawTranscript?.(originalText, transcription);

  if (resolvedStyle.skipCleanup) {
    return rawTranscriptResult(transcription);
  }

  // A transcript made on this iPhone leaves it only for the cleanup route pinned for it;
  // otherwise it is cleaned by On-Device cleanup or not at all.
  if (transcription.provider === 'local' && !cleansLocalTranscript(request)) {
    return rawTranscriptResult(transcription);
  }

  // Cancelled while transcribing: skip the cleanup call entirely. The
  // caller discards this result, so cleaning it would only waste the work.
  if (lifecycle.shouldCancel?.()) {
    return rawTranscriptResult(transcription);
  }
  if (
    request.cleanupEnabled === false ||
    (request.requestContext === 'keyboard' && request.keyboardTone === 'raw')
  ) {
    return rawTranscriptResult(transcription);
  }
  if (await skipsLocalModeCleanup(request)) return rawTranscriptResult(transcription);

  let cleanupWarning: string | undefined;
  lifecycle.onStage?.('cleaning', { fusedCleanup: false });
  // Tone/custom style applies only to keyboard dictation; snippet triggers to dictation
  // contexts (recording/keyboard) — never to file uploads.
  const style = cleanupStyleForRequest(request, resolvedStyle);
  const finalText = await cleanupTranscript(originalText, {
    inferenceRoute: request.cleanupRoute,
    cleanupUnavailable: request.cleanupUnavailable,
    requireProvider: transcription.provider === 'byok',
    cleanupEnabled: request.cleanupEnabled,
    shouldCancel: lifecycle.shouldCancel,
    onSkipped: (message) => {
      cleanupWarning = message;
      addFallback(run, 'cleanup', message);
    },
    onAttempt: (model, elapsedMs) => {
      run.textModel = knownModel(model);
      run.cleanupMs = elapsedMs;
    },
    tone: style.tone,
    customStyle: style.customStyle,
    fromStyleRule: style.fromStyleRule,
    language: resolvedStyle.cleanupLanguage,
    includeSnippetTriggers: isDictationContext(request.requestContext),
    context: cleanupContextForRequest(request.requestContext),
  });
  const cleanupApplied = finalText !== originalText;
  const cleanedTranscription: TranscriptionResponse = {
    ...transcription,
    cleanupWarning,
    text: finalText,
    originalText,
    cleanupApplied,
    fusedCleanup: false,
  };
  lifecycle.onCleanupDone?.(cleanedTranscription);

  return {
    text: finalText,
    originalText,
    transcription: cleanedTranscription,
    cleanupApplied,
    fusedCleanup: false,
  };
}

async function runTranscribeAndCleanup(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  resolvedStyle: ResolvedDictationStyle = { skipCleanup: false },
): Promise<DictationProcessingResult> {
  let serialRequest = request;
  if (await shouldAttemptFusedCloudCleanup(request, resolvedStyle)) {
    lifecycle.onStage?.('transcribing', { fusedCleanup: true });
    try {
      const transcription = await withRetry(
        () => TranscriptionService.transcribeWithCloudCleanup(request),
        transcriptionRetry(lifecycle),
      );
      run.speechModel = speechModel(transcription);
      run.transcribeMs = validTime(transcription.processingMs);
      run.cleanupMs = validTime(transcription.cleanupMs);
      lifecycle.onTranscribeDone?.(transcription);

      return await finishFusedTranscription(request, lifecycle, run, transcription, resolvedStyle);
    } catch (error) {
      if (!TranscriptionService.isFusedCleanupUnavailableError(error)) {
        throw error;
      }
      if (error.status !== undefined && request.guardedTake) {
        serialRequest = TranscriptionService.withGuardedFallbackSource(request, error);
      }
      addFallback(run, 'transcription', 'Combined transcription and cleanup was unavailable.');
      lifecycle.onFusedCleanupFallback?.(error);
    }
  }

  return runSerialTranscribeAndCleanup(serialRequest, lifecycle, run, resolvedStyle);
}

async function finishFusedTranscription(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  transcription: TranscriptionResponse,
  resolvedStyle: ResolvedDictationStyle = { skipCleanup: false },
): Promise<DictationProcessingResult> {
  const originalText = transcription.originalText || transcription.text;
  lifecycle.onRawTranscript?.(originalText, transcription);
  if (transcription.cleanupApplied) {
    if (lifecycle.shouldCancel?.()) return rawTranscriptResult(transcription);
    lifecycle.onCleanupDone?.(transcription);
    return {
      text: transcription.text,
      originalText,
      transcription,
      cleanupApplied: true,
      fusedCleanup: true,
    };
  }

  // Fused cleanup didn't apply; a separate cleanup pass would follow. Skip
  // it when the user has cancelled — the caller discards this result.
  if (lifecycle.shouldCancel?.()) {
    return rawTranscriptResult(transcription);
  }

  lifecycle.onStage?.('cleaning', { fusedCleanup: false });
  let cleanupWarning: string | undefined;
  const style = cleanupStyleForRequest(request, resolvedStyle);
  const finalText = await cleanupTranscript(originalText, {
    shouldCancel: lifecycle.shouldCancel,
    onSkipped: (reason): void => {
      cleanupWarning = reason;
      addFallback(run, 'cleanup', reason);
    },
    onAttempt: (model, elapsedMs) => {
      run.textModel = knownModel(model);
      run.cleanupMs = elapsedMs;
    },
    inferenceRoute: request.cleanupRoute,
    tone: style.tone,
    customStyle: style.customStyle,
    fromStyleRule: style.fromStyleRule,
    language: resolvedStyle.cleanupLanguage,
    includeSnippetTriggers: isDictationContext(request.requestContext),
    context: cleanupContextForRequest(request.requestContext),
  });
  const cleanedTranscription: TranscriptionResponse = {
    ...transcription,
    cleanupWarning,
    text: finalText,
    originalText,
    cleanupApplied: finalText !== originalText,
    fusedCleanup: false,
  };
  lifecycle.onCleanupDone?.(cleanedTranscription);
  return {
    text: finalText,
    originalText,
    transcription: cleanedTranscription,
    cleanupApplied: finalText !== originalText,
    fusedCleanup: false,
  };
}

// Single chokepoint for snippet expansion: every dictation path (fused, serial,
// local/private, cancelled) flows through here. Expand the FINAL text — and the
// mirrored transcription.text — for dictation contexts only (`recording` /
// `keyboard`); `file` uploads are left untouched, matching desktop. `originalText`
// stays the raw, unexpanded transcript.
async function processTranscriptionJob(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  resolvedStyle: ResolvedDictationStyle = { skipCleanup: false },
  recovered?: { transcription: TranscriptionResponse; fusedCleanup: boolean },
): Promise<DictationProcessingResult> {
  const captured = snapshotTextInference(request.provider);
  const pinnedRequest: TranscriptionRequest = {
    ...request,
    cleanupRoute: request.cleanupRoute ?? captured.cleanupRoute,
    cleanupUnavailable:
      request.cleanupUnavailable ??
      (request.cleanupRoute ? undefined : captured.cleanupUnavailable),
  };
  if (request.provider === 'byok' && !request.inferenceRoute) {
    throw new Error('The original provider route is unavailable. Start a new transcription.');
  }
  let result: DictationProcessingResult;
  if (recovered) {
    run.speechModel = speechModel(recovered.transcription);
    run.transcribeMs = validTime(recovered.transcription.processingMs);
    run.cleanupMs = validTime(recovered.transcription.cleanupMs);
    lifecycle.onTranscribeDone?.(recovered.transcription);
    result = recovered.fusedCleanup
      ? await finishFusedTranscription(
          pinnedRequest,
          lifecycle,
          run,
          recovered.transcription,
          resolvedStyle,
        )
      : await finishSerialTranscription(
          pinnedRequest,
          lifecycle,
          run,
          recovered.transcription,
          resolvedStyle,
        );
  } else {
    result = await runTranscribeAndCleanup(pinnedRequest, lifecycle, run, resolvedStyle);
  }
  result.transcription = {
    ...result.transcription,
    cleanupRoute: pinnedRequest.cleanupRoute,
    cleanupUnavailable: pinnedRequest.cleanupUnavailable,
  };
  if (!isDictationContext(request.requestContext)) return result;

  const snippetState = useSnippetsStore.getState();
  if (!snippetState.isLoaded || snippetState.entries.length === 0) return result;

  const expanded = expandSnippets(result.text, snippetState.entries);
  if (expanded === result.text) return result;

  return {
    ...result,
    text: expanded,
    transcription: { ...result.transcription, text: expanded },
  };
}

// Keyboard dictation only: translates the final text (cleaned or raw, snippets expanded) with the
// job's pinned cleanup route. originalText stays the raw transcript. A skipped or failed translation
// keeps the untranslated text, and its reason joins any warning cleanup left.
async function applyTranslation(
  result: DictationProcessingResult,
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle,
  run: RunRecord,
  ruleRequestedTranslation = false,
): Promise<DictationProcessingResult> {
  const target = request.translationTarget;
  if (request.requestContext !== 'keyboard' || !target) return result;
  if (request.localOnly) return result;
  if (
    ruleRequestedTranslation &&
    !isTranslationApplicable({
      mode: result.transcription.cleanupRoute?.mode ?? null,
      cleanupUnavailable: Boolean(result.transcription.cleanupUnavailable),
      guest: requiresRealAccount(useAuthStore.getState().user),
    })
  ) {
    return result;
  }
  const sourceLanguage =
    request.cleanupLanguage === null ? undefined : (request.cleanupLanguage ?? request.language);
  if (!shouldTranslate(sourceLanguage, target)) return result;
  if (lifecycle.shouldCancel?.() || !result.text.trim()) return result;

  let skipReason: string | undefined;
  lifecycle.onStage?.('translating');
  const translation = await translateTranscript(result.text, {
    target,
    inferenceRoute: result.transcription.cleanupRoute,
    cleanupUnavailable: result.transcription.cleanupUnavailable,
    onSkipped: (reason): void => {
      skipReason = reason;
      addFallback(run, 'translation', reason);
    },
    onAttempt: (model, elapsedMs) => {
      run.translationModel = knownModel(model);
      run.translateMs = elapsedMs;
    },
    shouldCancel: lifecycle.shouldCancel,
  });
  if (!translation.translated) {
    if (!skipReason) return result;
    return {
      ...result,
      transcription: {
        ...result.transcription,
        cleanupWarning: withTranslationWarning(result.transcription.cleanupWarning, skipReason),
      },
    };
  }
  return {
    ...result,
    text: translation.text,
    translatedTo: target,
    transcription: { ...result.transcription, text: translation.text, translatedTo: target },
  };
}

export async function finishRecoveredTranscription(
  request: TranscriptionRequest,
  recovered: { transcription: TranscriptionResponse; fusedCleanup: boolean },
  lifecycle: DictationProcessingLifecycle = {},
): Promise<DictationProcessingResult> {
  const {
    request: effectiveRequest,
    style,
    ruleRequestedTranslation,
  } = effectiveRequestWithStyleRule(request);
  const run: RunRecord = {};
  const result = await applyTranslation(
    await processTranscriptionJob(effectiveRequest, lifecycle, run, style, recovered),
    effectiveRequest,
    lifecycle,
    run,
    ruleRequestedTranslation,
  );
  return { ...result, transcription: { ...result.transcription, run } };
}

export async function transcribeAndCleanup(
  request: TranscriptionRequest,
  lifecycle: DictationProcessingLifecycle = {},
): Promise<DictationProcessingResult> {
  const {
    request: effectiveRequest,
    style,
    ruleRequestedTranslation,
  } = effectiveRequestWithStyleRule(request);
  return withActiveProviderJob(
    effectiveRequest.provider === 'byok' || effectiveRequest.guardedTake
      ? (effectiveRequest.guardedTake?.takeId ??
        effectiveRequest.jobId ??
        effectiveRequest.clientTranscriptionId)
      : undefined,
    async () => {
      const run: RunRecord = {};
      const result = await applyTranslation(
        await processTranscriptionJob(effectiveRequest, lifecycle, run, style),
        effectiveRequest,
        lifecycle,
        run,
        ruleRequestedTranslation,
      );
      return { ...result, transcription: { ...result.transcription, run } };
    },
  );
}
