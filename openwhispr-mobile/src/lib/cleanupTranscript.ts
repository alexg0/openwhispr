import { getPreferredTranscriptionLanguages } from '@/lib/transcriptionLanguage';
import { resolveMobileInferenceRoute } from '@/lib/mobileProviders';
import { ReasoningService } from '@/services/reasoning/ReasoningService';
import {
  capDictionaryForLocalGguf,
  isLocalCleanupOptionKey,
  LOCAL_CLEANUP_MODEL_SPECS,
  type LocalCleanupOptionKey,
} from '@/lib/localCleanupCatalog';
import {
  LocalCleanupModelService,
  resolveLocalCleanupChoice,
} from '@/services/reasoning/LocalCleanupModelService';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { getActiveCustomCleanupPrompt } from '@/store/useCustomPromptsStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import { requiresRealAccount } from './accountAccess';
import { AppleLLM } from './appleLLM';
import type {
  KeyboardTone,
  LocalReasoningReadiness,
  ReasoningRequest,
  TextInferenceSnapshot,
} from '@/types';
import { getDictationAgentName } from './dictationAgent';
import { buildDictationHintTiers } from './dictationHints';
import { splitLlmDictionary, type LlmDictionary } from './snippets';
import { fitDictionaryOnDevice } from './onDeviceDictionary';
import { CleanupOutputInvalidError } from './cleanupOutput';
import {
  buildProviderPrompt,
  corroboratedChineseScript,
} from '@/services/reasoning/buildProviderPrompt';
import {
  LOCAL_CLEANUP_MAX_TRANSCRIPT_TOKENS,
  countLocalReasoningTokens,
  estimateLocalTokens,
  getLocalReasoningUnavailableMessage,
  LocalReasoningError,
  UNSUPPORTED_LANGUAGE_MESSAGE,
} from './localReasoning';
import { keepsSpokenWords } from './keepsSpokenWords';
import { withRetry, createApiRetryStrategy } from './retry';
import {
  gateAppleCleanup,
  languageCheckMessage,
  languageGateMessage,
  verifyAppleReply,
} from './appleLanguageCheck';
import { classifyFailure, retriesBeforeFallback } from './profileFallback';
import { isDefaultProfileCleanupPrompt } from './dictationProfiles';

// Only 'keyboard' and 'recording' are dictation, where the prompt is told the assistant's name.
type DictationCleanupContext = 'keyboard' | 'recording';
type CleanupContext = DictationCleanupContext | 'notes' | 'meeting';

interface CleanupOptions
  extends Pick<TextInferenceSnapshot, 'cleanupRoute' | 'cleanupUnavailable'> {
  inferenceRoute?: ReasoningRequest['inferenceRoute'];
  requireProvider?: boolean;
  cleanupEnabled?: boolean;
  onSkipped?: (reason: string) => void;
  onAttempt?: (model: string | undefined, elapsedMs: number) => void;
  tone?: KeyboardTone;
  customStyle?: string;
  fromStyleRule?: boolean;
  /** Optional language override from an active style rule; null forces auto-detect. */
  language?: string | null;
  includeSnippetTriggers?: boolean;
  context?: CleanupContext;
  shouldCancel?: () => boolean;
  // A dictation profile's cleanup stage. It replaces the custom prompt (tone is a separate pass), and the failure is
  // handed to onError so Automatic can decide on a fallback instead of keeping the raw text.
  profile?: ProfileCleanupOptions;
  onError?: (error: unknown) => void;
}

export interface ProfileCleanupOptions {
  prompt: string;
  reasoningEffort?: string;
  temperature?: number;
  customJson?: string;
  // Automatic: retries follow the failure kind instead of the stock cleanup rules.
  automatic?: boolean;
}

export const CLEANUP_TIMEOUT_MS = 12_000;
export const CLEANUP_MAX_RETRIES = 1;
export const CLEANUP_INITIAL_RETRY_DELAY_MS = 750;

const CANCEL_POLL_MS = 250;

// Aborts after `timeoutMs`, or once `shouldCancel` reports the dictation was cancelled (the
// keyboard's cancel is a flag the app polls, not an event).
export function createTimeoutSignal(
  timeoutMs: number,
  shouldCancel?: () => boolean,
): {
  signal: AbortSignal;
  cancel: () => void;
} {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const poll = shouldCancel
    ? setInterval(() => {
        if (shouldCancel()) controller.abort();
      }, CANCEL_POLL_MS)
    : undefined;
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timeout);
      if (poll) clearInterval(poll);
    },
  };
}

// Apple Intelligence writes a cleaned copy about as long as the transcript, at roughly 30 tokens a
// second on an iPhone 15 Pro (Apple's figure), so a long one can't finish in Cloud's 12 s. The rate
// here is lower so a slower or busier iPhone still finishes; the [reasoning] dev log reports the
// real one. The startup allowance covers the readiness and budget checks and loading the model.
const LOCAL_CLEANUP_TOKENS_PER_SECOND = 25;
const LOCAL_CLEANUP_STARTUP_MS = 5_000;

export function localCleanupTimeoutMs(transcriptTokens: number): number {
  return Math.max(
    CLEANUP_TIMEOUT_MS,
    LOCAL_CLEANUP_STARTUP_MS + (transcriptTokens / LOCAL_CLEANUP_TOKENS_PER_SECOND) * 1000,
  );
}

const TOO_LONG_FOR_ON_DEVICE = 'This transcript is too long for On-Device cleanup.';

// Why an on-device pass can't run, or the resolved engine and timeout budget.
async function prepareLocalRun(
  text: string,
  pickedModel?: LocalCleanupOptionKey,
): Promise<
  | { skipReason: string }
  | { engine: 'openwhispr-gguf'; timeoutMs: number }
  | { engine: 'apple-fm'; tokens: number; readiness: LocalReasoningReadiness }
> {
  let { choice, appleReadiness } = await resolveLocalCleanupChoice(pickedModel);
  // Refresh Apple Intelligence readiness once if nothing is currently ready, since a change in
  // iOS Settings outlives the cached promise.
  if (choice.engine === 'none' && appleReadiness.status !== 'ready') {
    ({ choice, appleReadiness } = await resolveLocalCleanupChoice(pickedModel, {
      refreshAppleReadiness: true,
    }));
  }

  if (choice.engine === 'openwhispr-gguf') {
    // OpenWhispr Text Edit chunks long transcripts in 600-word parts; scale timeout generously
    // using both word count and character length so unspaced CJK/Thai dictations and background
    // CPU fallback complete without false timeouts.
    const trimmed = text.trim();
    const words = trimmed.split(/\s+/u).filter(Boolean).length;
    const effectiveUnits = Math.max(words, Math.ceil(trimmed.length / 4));
    const timeoutMs = Math.max(CLEANUP_TIMEOUT_MS, 10_000 + (effectiveUnits / 10) * 1000);
    return { engine: 'openwhispr-gguf', timeoutMs };
  }

  if (choice.engine === 'apple-fm') {
    const tokens = (await countLocalReasoningTokens({ prompt: text })) ?? estimateLocalTokens(text);
    return tokens > LOCAL_CLEANUP_MAX_TRANSCRIPT_TOKENS
      ? { skipReason: TOO_LONG_FOR_ON_DEVICE }
      : { engine: 'apple-fm', tokens, readiness: appleReadiness };
  }

  if (LocalCleanupModelService.isAvailable()) {
    const preferredTitle = LOCAL_CLEANUP_MODEL_SPECS[choice.preferred].title;
    return {
      skipReason: `Download "${preferredTitle}" in Settings → AI Models → Text Cleanup or enable Apple Intelligence to run On-Device cleanup.`,
    };
  }
  return { skipReason: getLocalReasoningUnavailableMessage(appleReadiness) };
}

// Apple Intelligence and local cleanup failures say what happened. The only signal a cleanup run
// gets is its timeout, so a cancelled one took too long.
function cleanupFailureReason(error: unknown, isLocal: boolean): string {
  if (error instanceof LocalReasoningError) {
    if (error.code === 'APPLE_LLM_CANCELLED') return 'Apple Intelligence took too long.';
    if (error.code === 'APPLE_LLM_RATE_LIMITED') return 'Apple Intelligence was busy.';
    if (error.code === 'APPLE_LLM_UNSUPPORTED_LANGUAGE') return UNSUPPORTED_LANGUAGE_MESSAGE;
    if (error.code === 'LOCAL_CONTEXT_LIMIT' || error.code === 'APPLE_LLM_CONTEXT_LIMIT') {
      return TOO_LONG_FOR_ON_DEVICE;
    }
  }
  if (error instanceof CleanupOutputInvalidError) {
    if (error.reason === 'empty_output') return 'Cleanup returned no text.';
    if (error.reason === 'duplicated_transcript') return 'AI cleanup repeated the transcript.';
    return 'AI cleanup returned far more text than was dictated.';
  }
  if (isLocal && error instanceof Error && error.name === 'AbortError') {
    return 'On-device cleanup took too long.';
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === 'OUTPUT_TRUNCATED') {
    return 'On-device cleanup output was truncated.';
  }
  return 'Cleanup failed.';
}

function isDictationCleanupContext(context: CleanupContext | undefined): boolean {
  return context === 'keyboard' || context === 'recording';
}

// Applies the user's configured post-transcription cleanup. Returns the
// original text unchanged when cleanup is disabled or the reasoning call
// fails, so callers can always use the result as the canonical transcript.
export async function cleanupTranscript(
  rawText: string,
  options: CleanupOptions = {},
): Promise<string> {
  const cfg = useConfigStore.getState().config;
  if (!(options.cleanupEnabled ?? cfg?.cleanupEnabled ?? true)) return rawText;
  // The serial pass goes through /api/reason, which refuses an anonymous
  // onboarding session (the fused pass inside /api/transcribe does not). Skip
  // the doomed round trip and hand the transcript back as is — exactly what
  // the failure path would have done after the 403.
  // Nothing to clean. Sending empty text to the reasoning model invites it to
  // echo its own instructions ("Transcribed speech to clean…") as the result,
  // which would then be inserted as a phantom transcript.
  if (!rawText.trim()) return rawText;

  const preferred =
    options.language !== undefined ? (options.language ?? undefined) : cfg?.preferredLanguage;
  // A dictation with several languages picked may be in any of them, so cleanup isn't told one.
  const severalSpoken =
    options.language === undefined &&
    isDictationCleanupContext(options.context) &&
    getPreferredTranscriptionLanguages().length > 1;
  const lang = preferred && preferred !== 'auto' && !severalSpoken ? preferred : undefined;
  // Apple's on-device cleanup uses the language only to pick Chinese characters, and only once
  // detection hears Chinese alone, so the saved script survives several picked languages.
  const chineseScriptPick = preferred === 'zh-TW' || preferred === 'zh-CN' ? preferred : undefined;
  const hintTiers = buildDictationHintTiers(options.includeSnippetTriggers ?? false);
  let dictionary = splitLlmDictionary(hintTiers);

  const activeMode = useProcessingModeStore.getState().activeMode;
  // The cleanup prompt keeps the assistant's name as dictated words. Saying it gives no command:
  // the voice assistant is the keyboard's compose button.
  const agentName = isDictationCleanupContext(options.context)
    ? getDictationAgentName(cfg ?? { defaultMode: activeMode })
    : undefined;

  let timeoutMs = CLEANUP_TIMEOUT_MS;
  const snapshottedRoute = options.inferenceRoute ?? options.cleanupRoute;
  if (options.cleanupUnavailable) {
    options.onSkipped?.(options.cleanupUnavailable);
    return rawText;
  }
  const configuredRoute = snapshottedRoute ?? cfg?.inference?.cleanup;
  const requireProvider =
    options.requireProvider || (!configuredRoute && activeMode === 'providers');
  if (requireProvider && !snapshottedRoute && configuredRoute?.mode !== 'providers') {
    options.onSkipped?.('Choose a cleanup provider in AI Models. Your raw transcript is saved.');
    return rawText;
  }
  if (
    (configuredRoute?.mode === 'openwhispr' || !configuredRoute) &&
    requiresRealAccount(useAuthStore.getState().user)
  ) {
    options.onSkipped?.('Sign in to use OpenWhispr cleanup. Your raw transcript is saved.');
    return rawText;
  }
  const resolved = resolveMobileInferenceRoute({
    scope: 'cleanup',
    selection: configuredRoute ?? { mode: 'openwhispr' },
    privateContent: false,
    policy: { status: 'unmanaged' },
  });
  if (!resolved.ok) {
    options.onSkipped?.('The cleanup route is unavailable. Your raw transcript is saved.');
    return rawText;
  }
  const inferenceRoute = resolved.route;
  // A cleanup provider route only ever comes from the provider the user saved for cleanup, so it is
  // sent there even in On-Device mode. An on-device route takes the privacy hint. A Cloud route is
  // either the user's choice or a Cloud fallback they just consented to while still in private
  // mode; hinting it would make ReasoningService demand local reasoning and fail the cleanup.
  const routing =
    inferenceRoute.mode === 'providers'
      ? { sendToChosenProvider: true }
      : inferenceRoute.mode === 'local'
        ? { isPrivateNote: useProcessingModeStore.getState().activeMode === 'private' }
        : undefined;
  // One request for the on-device budget and the call itself, so the two can't drift.
  const request: ReasoningRequest = {
    text: rawText,
    inferenceRoute,
    inferenceScope: 'cleanup',
    ...(routing ? { routing } : {}),
    // Pass spoken language only; omit locale (UI language, not dictation language)
    // so openwhispr-api uses the default English base prompt.
    language: lang,
    tone: options.tone,
    ...(options.customStyle ? { customStyle: options.customStyle } : {}),
    ...(options.fromStyleRule ? { fromStyleRule: true } : {}),
    agentName,
    customPrompt: options.profile ? undefined : getActiveCustomCleanupPrompt(),
    ...(options.profile
      ? {
          profile: {
            prompt: options.profile.prompt,
            reasoningEffort: options.profile.reasoningEffort,
            customJson: options.profile.customJson,
          },
          temperature: options.profile.temperature,
          tone: inferenceRoute.mode === 'openwhispr' ? options.tone : undefined,
        }
      : {}),
  };
  const withDictionary = ({ personal, shared }: LlmDictionary): ReasoningRequest => ({
    ...request,
    customDictionary: personal.length > 0 ? personal : undefined,
    ...(shared.length > 0 ? { sharedDictionary: shared } : {}),
  });
  // Say why an on-device pass can't run, rather than retrying into a generic failure.
  let isAppleOnDevice = false;
  let appleLanguages: string[] | undefined;
  if (inferenceRoute.mode === 'local') {
    // Apple's default cleanup can drop a spoken clause without any check seeing it, so a profile
    // on the default prompt types the recognizer's text, checked before any on-device model,
    // Text Edit included, can be picked in Apple's place.
    if (options.profile && isDefaultProfileCleanupPrompt(options.profile.prompt)) return rawText;
    const pickedCleanupModel = isLocalCleanupOptionKey(configuredRoute?.modelId)
      ? configuredRoute.modelId
      : undefined;
    const localRun = await prepareLocalRun(rawText, pickedCleanupModel);
    if ('skipReason' in localRun) {
      options.onSkipped?.(`${localRun.skipReason} Your raw transcript is saved.`);
      return rawText;
    }
    if (localRun.engine === 'openwhispr-gguf') {
      timeoutMs = localRun.timeoutMs;
      dictionary = capDictionaryForLocalGguf(dictionary);
    } else {
      isAppleOnDevice = true;
      // Tones are a Cloud option, and one can translate on Apple's model. A recovered keyboard job
      // brings its saved tone here whatever the route.
      request.tone = undefined;
      if (severalSpoken && !request.language && !request.customPrompt && chineseScriptPick) {
        request.language = chineseScriptPick;
      }
      timeoutMs = localCleanupTimeoutMs(localRun.tokens);
      request.spokenLanguages = await AppleLLM.detectLanguages(rawText);
      if (options.profile) {
        const gate = await gateAppleCleanup(rawText);
        if (!gate.ok) {
          options.onSkipped?.(`${languageGateMessage(gate)} Your raw transcript is saved.`);
          return rawText;
        }
        appleLanguages = gate.languages;
      }
      // Built as ReasoningService builds the on-device cleanup prompt.
      dictionary = await fitDictionaryOnDevice(
        hintTiers,
        (candidate) => {
          const prompt = buildProviderPrompt(withDictionary(candidate));
          return { instructions: prompt.systemPrompt, prompt: prompt.text };
        },
        localRun.readiness,
      );
    }
  }
  const finalRequest = withDictionary(dictionary);
  const chineseScript = corroboratedChineseScript(
    finalRequest.spokenLanguages,
    finalRequest.language,
  );

  const startedAt = Date.now();
  try {
    let retryCount = 0;
    const retryStrategy = createApiRetryStrategy();
    const result = await withRetry(
      async () => {
        const { signal, cancel } = createTimeoutSignal(timeoutMs, options.shouldCancel);
        try {
          if (options.shouldCancel?.()) throw new Error('Cleanup cancelled');
          return await ReasoningService.processText({ ...finalRequest, signal, timeoutMs });
        } finally {
          cancel();
        }
      },
      {
        ...retryStrategy,
        maxRetries: CLEANUP_MAX_RETRIES,
        initialDelay: CLEANUP_INITIAL_RETRY_DELAY_MS,
        shouldRetry: (error) => {
          if (options.shouldCancel?.()) return false;
          if (options.profile?.automatic) {
            return (
              retriesBeforeFallback(classifyFailure(error)) > 0 &&
              classifyFailure(error) !== 'other'
            );
          }
          if (error instanceof CleanupOutputInvalidError) return false;
          if (error instanceof Error && error.name === 'AbortError') return false;
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            (error as { code?: unknown }).code === 'OUTPUT_TRUNCATED'
          ) {
            return false;
          }
          return retryStrategy.shouldRetry?.(error) ?? true;
        },
        onRetry: (attempt, error, delayMs) => {
          retryCount = attempt;
          if (__DEV__) {
            console.log(
              `[cleanup] retry=${attempt} delayMs=${delayMs} error=${
                configuredRoute?.mode === 'providers'
                  ? 'provider request failed'
                  : error instanceof Error
                    ? error.message
                    : String(error)
              }`,
            );
          }
        },
      },
    );
    options.onAttempt?.(result.model, Date.now() - startedAt);
    if (__DEV__) {
      console.log(`[cleanup] elapsedMs=${Date.now() - startedAt} retries=${retryCount}`);
    }
    // A reasoning model can spend its whole reply thinking; an empty result
    // would otherwise replace the transcript with nothing.
    if (!result.text.trim()) {
      options.onSkipped?.('Cleanup returned no text. Your raw transcript is saved.');
      return rawText;
    }
    // Apple's model translates or rewords some speech despite the prompt; stock cleanup keeps the
    // transcript when the reply has words that were never spoken.
    if (isAppleOnDevice && options.profile && appleLanguages) {
      const verdict = await verifyAppleReply(rawText, result.text, appleLanguages);
      if (!verdict.ok) {
        options.onSkipped?.(`${languageCheckMessage(verdict)} Your raw transcript is saved.`);
        return rawText;
      }
      return result.text;
    }
    if (
      isAppleOnDevice &&
      !options.profile &&
      !finalRequest.customPrompt &&
      !keepsSpokenWords(rawText, result.text, { chineseScript })
    ) {
      options.onSkipped?.('Cleanup changed your wording. Your raw transcript is saved.');
      return rawText;
    }
    return result.text;
  } catch (err) {
    options.onAttempt?.(undefined, Date.now() - startedAt);
    options.onError?.(err);
    options.onSkipped?.(
      `${cleanupFailureReason(err, inferenceRoute.mode === 'local')} Your raw transcript is saved.`,
    );
    if (configuredRoute?.mode !== 'providers')
      console.warn('Reasoning failed after retries, using original transcription:', err);
    return rawText;
  }
}
