import { isProviderJobActive } from '@/lib/providerJobActivity';
import {
  snapshotKeyboardInferenceRoute,
  readKeyboardInferenceRoute,
  readKeyboardProviderResult,
  clearKeyboardProviderRecovery,
} from '@/lib/keyboardInferenceRoute';
import { useEffect, useRef } from 'react';
import { AppState, Linking } from 'react-native';
import * as Application from 'expo-application';
import * as Clipboard from 'expo-clipboard';
import { useHandoffStore } from '@/store/useHandoffStore';
import { useKeyboardRecoveryStore } from '@/store/useKeyboardRecoveryStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import { useTranscriptStore } from '@/store/useTranscriptStore';
import { releaseWinnerAudio } from '@/lib/releaseWinnerAudio';
import { keepsSuccessfulAudio, keepTakeAudio, keptAudioEpoch } from '@/lib/keptTakeAudio';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { getPickedLocalModel } from '@/lib/inferenceRouting';
import {
  decodeNativeKeyboardContext,
  encodeNativeKeyboardContext,
} from '@/lib/nativeKeyboardContext';
import { settleKeyboardTake } from '@/lib/settleKeyboardTake';
import type { AuthUser, CachedSession } from '@/lib/authClient';
import {
  TranscriptionService,
  isLocalModelMissingError,
} from '@/services/transcription/TranscriptionService';
import { cleanupTranscript } from '@/lib/cleanupTranscript';
import { prewarmLocalCleanup } from '@/lib/prewarmLocalCleanup';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import {
  snapshotKeyboardTone,
  readKeyboardToneSnapshot,
  snapshotKeyboardStyleRule,
  readKeyboardStyleRuleSnapshot,
} from '@/lib/keyboardToneSync';
import { applyStyleRuleToRequest, resolveCleanupStyleForKeyboard } from '@/lib/keyboardStyleRules';
import { runWithProfileFallback } from '@/lib/runWithProfileFallback';
import { isOfflineProfile } from '@/lib/dictationProfiles';
import type { TranscriptionRequest } from '@/types';
import {
  snapshotKeyboardTranslation,
  readKeyboardTranslationSnapshot,
} from '@/lib/keyboardTranslationSync';
import {
  isTranslationApplicable,
  shouldTranslate,
  translationFailureReason,
  withTranslationWarning,
} from '@/lib/keyboardTranslation';
import { translateTranscript } from '@/lib/translateTranscript';
import {
  snapshotKeyboardAgentRequest,
  readKeyboardAgentJob,
  clearKeyboardAgentJob,
  consumeKeyboardAgentAction,
  type KeyboardAgentJob,
} from '@/lib/keyboardAgentSync';
import { generateForJob, handleAgentAction } from '@/services/agent/AgentComposerService';
import { expandSnippets } from '@/lib/snippets';
import {
  captureDictationContext,
  recordDictationCompleted,
  type ProductEventsCaptureContext,
} from '@/lib/productEvents';
import { countSpokenWords } from '@/lib/wordCount';
import { normalizeSpokenDurationMs } from '@/lib/dictationStats';
import { useSnippetsStore } from '@/store/useSnippetsStore';
import { analyzeSpeechActivity, serializeSpeechActivityMetrics } from '@/lib/speechActivity';
import { getPreferredTranscriptionLanguage } from '@/lib/transcriptionLanguage';
import { toFriendlyTranscriptionErrorMessage } from '@/lib/transcriptionErrors';
import {
  deleteManagedTranscriptAudio,
  extensionForAudio,
  retainTranscriptAudio,
} from '@/lib/transcriptAudio';
import {
  AppGroupStorage,
  APP_GROUP_KEYS,
  addRecordingStoppedListener,
  addRecordingErrorListener,
  addBackgroundRecordingStartedListener,
  addKeyboardStatusChangedListener,
  addAgentActionListener,
} from '../../modules/app-group-storage/src';
import { LiveActivity } from '../../modules/live-activity/src';
import { isNoSpeechError } from '@/lib/permissions';
import { returnToHost } from '@/lib/handoffReturn';

const NO_SPEECH_DISPLAY_MS = 2200;

const KEYBOARD_DICTATION_ROUTE = 'keyboard-dictation';
// Opened by the keyboard's "Turn on Full Access" pill. Navigation is expo-router's
// (app/keyboard-full-access.tsx); this handler only records the deep link in case
// AuthScreen is currently mounted, and must never start a job.
const KEYBOARD_FULL_ACCESS_ROUTE = 'keyboard-full-access';
const HANDOFF_THROTTLE_MS = 45_000;
// How long an Activate tap recorded by the keyboard stays actionable. Covers a
// cold launch (a few seconds) without resurrecting genuinely stale taps.
const HANDOFF_INTENT_FRESH_MS = 15_000;
const KEYBOARD_AUDIO_FORMAT_ENV = (process.env.EXPO_PUBLIC_KEYBOARD_AUDIO_FORMAT || 'auto')
  .trim()
  .toLowerCase();
const COMPRESSED_AUDIO_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

type KeyboardRecordingFormat = 'm4a' | 'wav';

type KeyboardStatus =
  | 'idle'
  | 'recording'
  | 'transcribing'
  | 'cleaning'
  | 'ready'
  | 'error'
  | 'no_speech'
  // Private mode but the on-device model isn't downloaded. We never fall back to
  // the cloud from the keyboard (no way to ask for consent here) — the keyboard
  // tells the user to finish setup in the app.
  | 'setup_required'
  // Agent mode: the spoken instruction transcribed; the composer is generating.
  | 'agent_generating'
  // Agent mode: generation finished and the result is written for the keyboard.
  | 'agent_ready'
  // Agent mode: transcription or generation failed (detail carries the reason,
  // e.g. usage_limit / session_expired).
  | 'agent_error';

function createKeyboardJobId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isSelfHosted(hostBundle: string | null): boolean {
  if (!hostBundle) return false;
  const ownBundleId = Application.applicationId?.toLowerCase();
  if (!ownBundleId) return false;
  const normalized = hostBundle.trim().toLowerCase();
  return normalized === ownBundleId || normalized.startsWith(ownBundleId + '.');
}

function resolveKeyboardRecordingFormat(activeMode: string): KeyboardRecordingFormat {
  if (activeMode === 'private') {
    return 'wav';
  }
  if (KEYBOARD_AUDIO_FORMAT_ENV === 'wav') {
    return 'wav';
  }
  if (
    KEYBOARD_AUDIO_FORMAT_ENV === 'm4a' ||
    KEYBOARD_AUDIO_FORMAT_ENV === 'aac' ||
    KEYBOARD_AUDIO_FORMAT_ENV === 'compressed'
  ) {
    return 'm4a';
  }

  if (AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED) !== '1') {
    return 'm4a';
  }

  const unsupportedAtMs = Number(
    AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED_AT_MS) ?? '0',
  );
  if (!unsupportedAtMs || Date.now() - unsupportedAtMs > COMPRESSED_AUDIO_RECHECK_MS) {
    AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED);
    AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED_AT_MS);
    return 'm4a';
  }

  return 'wav';
}

// Failures only a change in AI Models can fix. The keyboard shows "Set up in
// app" for these; "Try again" would fail the same way.
const PROVIDER_SETUP_ERROR_CODES = new Set([
  'CREDENTIAL_MISSING',
  'CREDENTIAL_MISMATCH',
  'CREDENTIAL_REQUIRED',
  'INVALID_CREDENTIAL',
  'ENDPOINT_INVALID',
  'PROVIDER_HTTPS_REQUIRED',
  'PROVIDER_CERTIFICATE_UNTRUSTED',
  'PROVIDER_INVALID_RECOVERY_ROUTE',
  'PROVIDER_UNSUPPORTED',
  'MODEL_NOT_FOUND',
  'MODEL_REQUIRED',
  'MODEL_UNSUPPORTED',
  'POLICY_BLOCKED',
  'SELECTION_REQUIRED',
]);

function isProviderSetupError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && PROVIDER_SETUP_ERROR_CODES.has(code);
}

// Launch recovery runs before the session is restored; cleaning then would read
// a signed-in user as signed out and skip OpenWhispr cleanup.
function waitForAuthInitialized(): Promise<void> {
  return new Promise((resolve) => {
    if (useAuthStore.getState().isInitialized) {
      resolve();
      return;
    }
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (!state.isInitialized) return;
      unsubscribe();
      resolve();
    });
  });
}

export function useKeyboardHandoff(
  startupReady = true,
  cachedSession: CachedSession | null = null,
): void {
  const cachedSessionRef = useRef(cachedSession);
  cachedSessionRef.current = cachedSession;
  const startupReadyRef = useRef(startupReady);
  startupReadyRef.current = startupReady;
  const releaseStartupRef = useRef<(() => void) | null>(null);
  const activeRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);
  const currentJobIdRef = useRef<string | null>(null);
  const orphanCleanupInFlightRef = useRef(false);
  const dictationCaptureRef = useRef<{
    jobId: string;
    context: ProductEventsCaptureContext;
  } | null>(null);

  useEffect(() => {
    let mounted = true;
    let pendingUrl: string | null = null;
    let startupReleased = false;

    const captureDictationForJob = (jobId: string): void => {
      if (dictationCaptureRef.current?.jobId === jobId) return;
      const { isInitialized, isGuest, user } = useAuthStore.getState();
      const cached = !isInitialized && !isGuest && !user ? cachedSessionRef.current : null;
      const context =
        isInitialized || user
          ? captureDictationContext()
          : captureDictationContext(
              cached
                ? {
                    userId: cached.user.id,
                    isAnonymous: cached.user.isAnonymous,
                    cookie: cached.sessionCookie,
                  }
                : null,
            );
      dictationCaptureRef.current = { jobId, context };
    };

    // The account a job starts under. Before sign-in is restored the auth store is empty, so a
    // signed-in user would read as nobody; the cached session says who they are.
    const accountForJob = (): AuthUser | null => {
      const { isInitialized, isGuest, user } = useAuthStore.getState();
      if (user || isInitialized || isGuest) return user;
      return cachedSessionRef.current?.user ?? null;
    };

    let recordingHoldJobId: string | null = null;
    const acquireLocalRecordingHold = (jobId?: string | null) => {
      if (useProcessingModeStore.getState().activeMode !== 'private') return;
      recordingHoldJobId = jobId || '__active__';
      TranscriptionService.setLocalRecordingActive?.(true);
    };
    const releaseLocalRecordingHold = (jobId?: string | null) => {
      if (recordingHoldJobId === null) return;
      if (jobId && recordingHoldJobId !== jobId) return;
      recordingHoldJobId = null;
      TranscriptionService.setLocalRecordingActive?.(false);
    };
    const bindKeyboardTakeContext = (
      jobId: string,
      route: ReturnType<typeof snapshotKeyboardInferenceRoute>,
      tone: ReturnType<typeof snapshotKeyboardTone>,
      translationTarget: string | null,
    ): void => {
      const identity = dictationCaptureRef.current?.context.identity;
      // The profile's own stage choices travel in the context; they never ride in the route.
      const {
        profile,
        localModel: profileModel,
        cleanupEnabled: profileCleanup,
        ...plainRoute
      } = route;
      AppGroupStorage.takeAuthority.bindContext(
        jobId,
        encodeNativeKeyboardContext({
          route: plainRoute,
          tone,
          translationTarget,
          language: getPreferredTranscriptionLanguage() ?? null,
          localModel: profileModel ?? getPickedLocalModel('dictation') ?? null,
          cleanupEnabled:
            profileCleanup !== false && (useConfigStore.getState().config?.cleanupEnabled ?? true),
          ...(profile ? { profile } : {}),
          ...(keepsSuccessfulAudio() ? { keepAudio: true as const } : {}),
          usageIdentity: identity
            ? { userId: identity.userId, isAnonymous: identity.isAnonymous }
            : null,
        }),
      );
    };

    const begin = (jobId?: string | null) => {
      activeRef.current = true;
      startedAtRef.current = Date.now();
      if (jobId) {
        currentJobIdRef.current = jobId;
      }
    };

    const readActiveJobId = () =>
      AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_JOB_ID) || currentJobIdRef.current;

    // Job IDs embed their creation time (`${ms}-…` in the JS, keyboard, and
    // native generators), so staleness is decided by age, not strict equality:
    // the keyboard's job-id write and the app's read race across processes,
    // and a bookkeeping mismatch must never discard the transcript of the most
    // recent real recording.
    const jobTimestampMs = (jobId: string | null | undefined): number | null => {
      const ms = Number(jobId?.split('-')[0]);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    };

    const isCurrentJob = (jobId: string | null | undefined) => {
      if (!jobId) return true;
      const activeJobId = readActiveJobId();
      if (!activeJobId || activeJobId === jobId) return true;
      const jobTs = jobTimestampMs(jobId);
      const activeTs = jobTimestampMs(activeJobId);
      // Superseded only when a strictly newer job exists. Unparsable IDs keep
      // the old strict-mismatch behaviour.
      return jobTs !== null && activeTs !== null && jobTs >= activeTs;
    };

    const setCurrentJobId = (jobId: string) => {
      currentJobIdRef.current = jobId;
      AppGroupStorage.setItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_JOB_ID, jobId);
    };

    const clearPendingTranscriptState = () => {
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_PENDING_TRANSCRIPT);
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_PENDING_TRANSCRIPT_JOB_ID);
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT);
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID);
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_TRANSCRIPTION_ERROR);
    };

    const setKeyboardStatus = (status: KeyboardStatus, detail?: string) => {
      AppGroupStorage.setKeyboardStatus(status, detail ?? null);
      if (__DEV__) {
        console.log(`[keyboard-handoff] status=${status}${detail ? ` detail=${detail}` : ''}`);
      }
    };

    const prepareLocalModelIfNeeded = (options?: { prewarmCleanup?: boolean }) => {
      const { activeMode } = useProcessingModeStore.getState();
      const shouldPrewarmCleanup =
        options?.prewarmCleanup === true && AppState.currentState === 'active';
      const runCleanupPrewarm = () => {
        if (shouldPrewarmCleanup && AppState.currentState === 'active') {
          prewarmLocalCleanup({ context: 'keyboard' }).catch(() => undefined);
        }
      };
      if (activeMode === 'private') {
        TranscriptionService.prepareLocal(getPreferredTranscriptionLanguage())
          .catch((error) => {
            if (__DEV__) {
              console.warn('[keyboard-handoff] local model warm-up failed', error);
            }
          })
          .finally(runCleanupPrewarm);
        return;
      }
      runCleanupPrewarm();
    };

    const markTiming = (name: string) => {
      AppGroupStorage.markKeyboardTiming(name);
      if (__DEV__) {
        console.log(`[keyboard-handoff] timing ${name}`);
      }
    };

    const writeTimingMetric = (name: string, value: string | number | null | undefined) => {
      if (value === null || value === undefined) return;
      const serialized = typeof value === 'number' ? String(Math.round(value)) : value.trim();
      if (!serialized) return;
      AppGroupStorage.setItem(`keyboard_metric_${name}`, serialized);
    };

    const writeTranscriptionMetrics = (result: {
      endpoint?: string;
      mimeType?: string;
      fileSizeBytes?: number;
      uploadMs?: number;
      bodyBuildMs?: number;
      processingMs?: number;
      cleanupMs?: number;
      fusedCleanup?: boolean;
      serverTiming?: Record<string, string | number | boolean | null>;
    }) => {
      writeTimingMetric('endpoint', result.endpoint);
      writeTimingMetric('mime_type', result.mimeType);
      writeTimingMetric('file_size_bytes', result.fileSizeBytes);
      writeTimingMetric('upload_ms', result.uploadMs);
      writeTimingMetric('body_build_ms', result.bodyBuildMs);
      writeTimingMetric('server_processing_ms', result.processingMs);
      writeTimingMetric('cleanup_ms', result.cleanupMs);
      writeTimingMetric('fused_cleanup', result.fusedCleanup ? '1' : '0');
      if (result.serverTiming) {
        writeTimingMetric('server_timing_json', JSON.stringify(result.serverTiming));
      }
    };

    const writePendingTranscript = (text: string, jobId: string | null | undefined) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      if (jobId) {
        AppGroupStorage.setItem(APP_GROUP_KEYS.KEYBOARD_PENDING_TRANSCRIPT_JOB_ID, jobId);
      }
      if (!AppGroupStorage.setItem(APP_GROUP_KEYS.KEYBOARD_PENDING_TRANSCRIPT, trimmed)) {
        // App-group write failed (misconfigured entitlements/build). Without
        // this the transcript would vanish while the keyboard shows success.
        console.error('[keyboard-handoff] failed to write pending transcript to app group');
        setKeyboardStatus('error', 'pending_transcript_write_failed');
        return false;
      }
      markTiming('pending_transcript_written');
      setKeyboardStatus('ready');
      return true;
    };

    const cleanup = (options: { resetStatus?: boolean } = {}) => {
      activeRef.current = false;
      startedAtRef.current = null;
      useHandoffStore.getState().setActive(false);
      useHandoffStore.getState().setTranscribing(false);
      if (options.resetStatus !== false) {
        setKeyboardStatus('idle');
      }
      AppGroupStorage.endProcessingTask();
    };

    // The keyboard sets this flag when the user taps the X on the processing
    // pill. Read without clearing so the cleanup-skip checkpoint and the
    // discard checkpoint below both observe the same request.
    const isCancelRequested = () =>
      AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_CANCEL_REQUESTED) === '1';

    // Cancel checkpoint for the transcription phase: discard the result and
    // return to idle without inserting anything. The keyboard also drops a late
    // transcript by job id, so correctness doesn't depend on catching every race.
    const consumeCancelDuringProcessing = (): boolean => {
      if (!isCancelRequested()) return false;
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_CANCEL_REQUESTED);
      if (__DEV__) {
        console.log('[keyboard-handoff] cancel requested during processing; discarding transcript');
      }
      cleanup();
      return true;
    };

    const processOrphanedRawTranscript = async (trigger: string) => {
      if (orphanCleanupInFlightRef.current || activeRef.current) return;
      if (!useAuthStore.getState().isInitialized) {
        orphanCleanupInFlightRef.current = true;
        try {
          await waitForAuthInitialized();
        } finally {
          orphanCleanupInFlightRef.current = false;
        }
        // A dictation that started meanwhile owns the slots; the watchdog retries.
        if (activeRef.current) return;
      }
      const providerJobId = readActiveJobId();
      // A provider request still running in this process delivers its own result.
      if (providerJobId && isProviderJobActive(providerJobId)) return;
      let providerResult: ReturnType<typeof readKeyboardProviderResult>;
      if (providerJobId) {
        try {
          providerResult = readKeyboardProviderResult(providerJobId);
        } catch {
          clearKeyboardProviderRecovery(providerJobId);
          setKeyboardStatus(
            'error',
            'The original provider result is unavailable. Retry the recording.',
          );
          return;
        }
      }
      const mayRecoverLegacy = (id: string) => {
        try {
          return !AppGroupStorage.takeAuthority.listBlocked([id]).includes(id);
        } catch {
          return false;
        }
      };
      const raw = AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT);
      const rawText = providerResult?.text.trim() || raw?.trim();
      if (!rawText) {
        const audioUrl =
          providerJobId && AppGroupStorage.getItem(`keyboard_upload_audio.${providerJobId}`);
        if (
          providerJobId &&
          audioUrl &&
          mayRecoverLegacy(providerJobId) &&
          !useTranscriptStore.getState().transcripts.some((entry) => entry.id === providerJobId)
        ) {
          const route = readKeyboardInferenceRoute(providerJobId);
          if (route) {
            orphanCleanupInFlightRef.current = true;
            try {
              await useTranscriptStore.getState().addFailedTranscript(
                {
                  id: providerJobId,
                  audioUrl,
                  ...route,
                  requestContext: 'keyboard',
                  jobId: providerJobId,
                  keyboardTone: readKeyboardToneSnapshot(providerJobId),
                  keyboardStyleRule: readKeyboardStyleRuleSnapshot(providerJobId) ?? undefined,
                  translationTarget: readKeyboardTranslationSnapshot(providerJobId) ?? undefined,
                  errorMessage:
                    'The provider upload was interrupted. Retry uses the original provider.',
                },
                { mayWrite: () => mayRecoverLegacy(providerJobId) },
              );
              if (!mayRecoverLegacy(providerJobId)) return;
              clearKeyboardProviderRecovery(providerJobId);
              setKeyboardStatus('error', 'Provider upload interrupted. Retry from history.');
            } finally {
              orphanCleanupInFlightRef.current = false;
            }
          }
        }
        return;
      }

      const rawJobId =
        (providerResult ? providerJobId : undefined) ||
        AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID);
      if (!rawJobId) return;
      const mayRecover = () => mayRecoverLegacy(rawJobId);
      if (!mayRecover()) return;
      const activeJobId = readActiveJobId();
      if (!isCurrentJob(rawJobId)) {
        if (__DEV__) {
          console.warn(
            `[keyboard-handoff] ignoring stale orphan raw transcript trigger=${trigger} jobId=${rawJobId} active=${activeJobId}`,
          );
        }
        return;
      }

      orphanCleanupInFlightRef.current = true;
      setCurrentJobId(rawJobId);
      begin(rawJobId);
      setKeyboardStatus('cleaning');
      markTiming('orphan_raw_observed');

      let recoverySaved = false;
      try {
        markTiming('cleanup_start');
        // Orphan recovery bypasses transcribeAndCleanup, so apply the same
        // keyboard-dictation handling here: tone + snippet-trigger hints into
        // cleanup, then expand triggers in the final text (originalText stays raw).
        let recoveredRoute: ReturnType<typeof readKeyboardInferenceRoute>;
        let cleanupWarning: string | undefined;
        try {
          recoveredRoute = providerResult?.route ?? readKeyboardInferenceRoute(rawJobId);
        } catch {
          recoveredRoute = undefined;
        }
        const rawRule = readKeyboardStyleRuleSnapshot(rawJobId);
        const tone = readKeyboardToneSnapshot(rawJobId);
        const rawStyle = applyStyleRuleToRequest(
          {
            language: getPreferredTranscriptionLanguage(),
            keyboardTone: tone,
            translationTarget: readKeyboardTranslationSnapshot(rawJobId) ?? undefined,
            localOnly: recoveredRoute?.provider === 'local',
          },
          rawRule,
        );
        const translationTarget = rawStyle.translationTarget ?? null;
        // The server already cleaned this text (fused cleanup); the native uploader kept it in the
        // orphan slot only so its translation runs here.
        const alreadyCleaned =
          !providerResult &&
          AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID) ===
            rawJobId;
        if (!recoveredRoute) {
        if (!recoveredRoute) {
          if (!alreadyCleaned && !rawStyle.skipCleanup && tone !== 'raw') {
            cleanupWarning =
              'The original cleanup route is unavailable. Your raw transcript is saved.';
          } else if (translationTarget) {
            cleanupWarning = translationFailureReason(translationTarget);
          }
        }
        const orphanCleanupStyle = resolveCleanupStyleForKeyboard(
          {
            cleanupMode: recoveredRoute?.cleanupRoute?.mode,
            activeMode: useProcessingModeStore.getState().activeMode,
          },
          rawStyle,
        );
        const cleaned =
        const cleaned =
          alreadyCleaned ||
          rawStyle.skipCleanup ||
          tone === 'raw' ||
          !recoveredRoute ||
          recoveredRoute.provider === 'local'
            ? rawText
            : await cleanupTranscript(rawText, {
                inferenceRoute: recoveredRoute.cleanupRoute,
                cleanupUnavailable: recoveredRoute.cleanupUnavailable,
                requireProvider: recoveredRoute.provider === 'byok',
                onSkipped: (reason): void => {
                  cleanupWarning = reason;
                },
                tone: orphanCleanupStyle.tone,
                customStyle: orphanCleanupStyle.customStyle,
                fromStyleRule: orphanCleanupStyle.fromStyleRule,
                language: rawStyle.cleanupLanguage,
                includeSnippetTriggers: true,
                context: 'keyboard',
                shouldCancel: () => !mayRecover() || isCancelRequested(),
              });
        const expanded = expandSnippets(cleaned, useSnippetsStore.getState().entries);
        markTiming('cleanup_done');

        // Same translation step transcribeAndCleanup applies, on the same route as cleanup above.
        let finalText = expanded;
        let translatedTo: string | undefined;
        const ruleRequestedTranslation = Boolean(
          rawRule?.overrides?.translationTarget && rawRule.overrides.translationTarget !== 'off',
        );
        const authUser = useAuthStore.getState().user;
        const ruleTranslationAllowed =
          !ruleRequestedTranslation ||
          isTranslationApplicable({
            mode: recoveredRoute?.cleanupRoute?.mode ?? null,
            cleanupUnavailable: Boolean(recoveredRoute?.cleanupUnavailable),
            guest: !authUser || Boolean(authUser.isAnonymous),
          });
        const orphanSourceLanguage =
          rawStyle.cleanupLanguage === null
            ? undefined
            : (rawStyle.cleanupLanguage ?? rawStyle.language);
        if (
          recoveredRoute &&
          recoveredRoute.provider !== 'local' &&
          translationTarget &&
          ruleTranslationAllowed &&
          shouldTranslate(orphanSourceLanguage, translationTarget) &&
          !isCancelRequested() &&
          mayRecover() &&
          expanded.trim()
        ) {
          markTiming('translate_start');
          const translation = await translateTranscript(expanded, {
            target: translationTarget,
            inferenceRoute: recoveredRoute.cleanupRoute,
            cleanupUnavailable: recoveredRoute.cleanupUnavailable,
            onSkipped: (reason): void => {
              cleanupWarning = withTranslationWarning(cleanupWarning, reason);
            },
            shouldCancel: () => !mayRecover() || isCancelRequested(),
          });
          if (translation.translated) {
            finalText = translation.text;
            translatedTo = translationTarget;
          }
        }

        if (isCancelRequested()) {
          recoverySaved = true;
          clearKeyboardProviderRecovery(rawJobId);
          AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_CANCEL_REQUESTED);
          setKeyboardStatus('idle');
          return;
        }

        if (!mayRecover()) return;
        if (!isCurrentJob(rawJobId)) {
          if (__DEV__) {
            console.warn(`[keyboard-handoff] keeping stale orphan cleanup jobId=${rawJobId}`);
          }
          return;
        }

        if (!finalText.trim()) {
          recoverySaved = true;
          clearKeyboardProviderRecovery(rawJobId);
          setKeyboardStatus('no_speech');
          return;
        }

        await useTranscriptStore.getState().addTranscript(
          {
            id: rawJobId,
            audioUrl: AppGroupStorage.getItem(`keyboard_upload_audio.${rawJobId}`) ?? undefined,
            jobId: rawJobId,
            text: finalText,
            originalText: rawText,
            provider: recoveredRoute?.provider ?? 'cloud',
            inferenceRoute: recoveredRoute?.inferenceRoute,
            cleanupRoute: recoveredRoute?.cleanupRoute,
            cleanupUnavailable: recoveredRoute?.cleanupUnavailable,
            cleanupWarning,
            requestContext: 'keyboard',
            translatedTo,
          },
          mayRecover,
        );
        if (!mayRecover()) return;
        recoverySaved = true;
        clearKeyboardProviderRecovery(rawJobId);
      } catch (error) {
        if (isCurrentJob(rawJobId)) {
          setKeyboardStatus('error', error instanceof Error ? error.message : 'cleanup_error');
        }
      } finally {
        const orphanSlotJobId = AppGroupStorage.getItem(
          APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID,
        );
        // The orphan slot is shared: a newer job may have written it while this
        // one was cleaning, so only clear it while it still belongs to this job.
        if (recoverySaved && (!orphanSlotJobId || orphanSlotJobId === rawJobId)) {
          AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT);
          AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID);
          AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID);
        }
        orphanCleanupInFlightRef.current = false;
        cleanup({ resetStatus: false });
      }
    };

    const runOrphanCleanup = (trigger: string) => {
      processOrphanedRawTranscript(trigger).catch((error) => {
        if (__DEV__) {
          console.warn(`[keyboard-handoff] orphan cleanup failed trigger=${trigger}`, error);
        }
      });
    };

    const handleUrl = (incomingUrl: string | null | undefined) => {
      if (!incomingUrl) return;

      let route = '';
      let returnScheme: string | null = null;
      let hostBundle: string | null = null;
      let intent: string | null = null;
      try {
        const parsed = new URL(incomingUrl);
        const normalizedPath = parsed.pathname.replace(/^\/+/, '').toLowerCase();
        const normalizedHost = parsed.host.toLowerCase();
        route = normalizedPath || normalizedHost;
        returnScheme = parsed.searchParams?.get('returnScheme') ?? null;
        hostBundle = parsed.searchParams?.get('hostBundle') ?? null;
        intent = parsed.searchParams?.get('intent')?.toLowerCase() ?? null;
      } catch {
        return;
      }
      // expo-router navigates to the recovery screen on its own, so there is no
      // recording and no handoff state to set up. Record the link in case
      // AuthScreen is currently rendered instead of the navigator, so the
      // post-auth effect can route there once sign-in finishes.
      if (route === KEYBOARD_FULL_ACCESS_ROUTE) {
        useKeyboardRecoveryStore.getState().markRecoveryDeepLink();
        return;
      }
      if (route !== KEYBOARD_DICTATION_ROUTE) return;

      // This URL supersedes any pending Activate-tap intent stamped by the
      // keyboard — consume it so the fallback path can't double-start.
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_HANDOFF_INTENT_AT_MS);

      const selfHosted = isSelfHosted(hostBundle);

      // Regenerate wake-link (app was dead): the keyboard wrote keyboard_agent_action
      // before opening this URL. Replay it through the existing cold-start action
      // path — NOT a recording. The composer writes its own agent_ready/agent_error;
      // bounce the user back to the app they were in (the keyboard surfaces the
      // result there). This is the phantom-recording-free regenerate recovery path.
      if (intent === 'agent-action') {
        runAgentAction(`url:${intent}`);
        if (!selfHosted) {
          void returnToHost();
        }
        return;
      }

      if (!startupReadyRef.current) {
        pendingUrl = incomingUrl;
        return;
      }

      if (activeRef.current) {
        const startedAt = startedAtRef.current;
        if (!startedAt || Date.now() - startedAt < HANDOFF_THROTTLE_MS) {
          // A job is mid-flight; don't preempt it — but don't strand the user
          // in OpenWhispr either. Bounce back so the keyboard shows the live
          // recording/transcribing state instead of a dead tap.
          if (!selfHosted) {
            void returnToHost();
          }
          return;
        }
        cleanup();
      }

      const { activeMode } = useProcessingModeStore.getState();
      const recordingFormat = resolveKeyboardRecordingFormat(activeMode);

      const jobId = createKeyboardJobId();
      try {
        AppGroupStorage.takeAuthority.createKeyboardCapture(jobId);
      } catch {
        if (!selfHosted) void returnToHost();
        return;
      }
      const agentJob = intent === 'dictation' ? null : snapshotKeyboardAgentRequest(jobId);
      if (intent === 'agent-recording' && !agentJob) {
        try {
          AppGroupStorage.takeAuthority.cancel(jobId);
        } catch (error) {
          console.warn('[keyboard-handoff] Could not cancel an unstarted take:', error);
        }
        setKeyboardStatus('agent_error', 'request_expired');
        if (!selfHosted) void returnToHost();
        return;
      }
      currentJobIdRef.current = jobId;
      begin(jobId);
      const keyboardTone = snapshotKeyboardTone(jobId);
      snapshotKeyboardStyleRule(jobId);
      const translationTarget = snapshotKeyboardTranslation(jobId, accountForJob());
      try {
        const route = snapshotKeyboardInferenceRoute(jobId, { assistant: !!agentJob });
        captureDictationForJob(jobId);
        bindKeyboardTakeContext(jobId, route, keyboardTone, translationTarget);
      } catch {
        try {
          AppGroupStorage.takeAuthority.cancel(jobId);
        } catch (error) {
          console.warn('[keyboard-handoff] Could not cancel an unstarted take:', error);
        }
        setKeyboardStatus('setup_required', 'Complete provider setup in AI Models.');
        cleanup({ resetStatus: false });
        if (!selfHosted) {
          void returnToHost();
        }
        return;
      }
      markTiming('handoff_begin');
      AppGroupStorage.setItem(APP_GROUP_KEYS.KEYBOARD_RECORDING_FORMAT, recordingFormat);
      writeTimingMetric('recording_format_requested', recordingFormat);
      if (!selfHosted) {
        useHandoffStore.getState().setActive(true);
        // Activating dictation from another app turns dictation mode on. That
        // keeps the Dynamic Island pill alive across this and future dictations
        // (a persistent session activity, not one recreated per recording) and
        // warms the mic so the next handoff records without a cold start.
        // Idempotent when already on.
        LiveActivity.setDictationMode(true);
      }
      clearPendingTranscriptState();
      setKeyboardStatus('recording');
      acquireLocalRecordingHold(jobId);
      prepareLocalModelIfNeeded({
        prewarmCleanup: selfHosted && intent !== 'agent-recording' && !agentJob,
      });

      const trimmedReturn = returnScheme?.trim();
      if (trimmedReturn) AppGroupStorage.setItem('keyboard_return_url', trimmedReturn);
      const trimmedHost = hostBundle?.trim();
      if (trimmedHost) AppGroupStorage.setItem('keyboard_return_bundle', trimmedHost);

      captureDictationForJob(jobId);
      const started = AppGroupStorage.startNativeRecording(jobId);
      if (!started) {
        if (__DEV__) console.log('[keyboard-handoff] startNativeRecording failed');
        setKeyboardStatus('error', 'start_native_recording_failed');
        releaseLocalRecordingHold(jobId);
        cleanup({ resetStatus: false });
        // Return the user to the app they were dictating into — the keyboard
        // surfaces the error state there. Leaving them in OpenWhispr with no
        // visible failure is the worst outcome.
        if (!selfHosted) {
          void returnToHost();
        }
        return;
      }

      LiveActivity.startSession();

      if (!selfHosted) {
        void returnToHost();
      }
    };

    // Regenerate (keyboard_agent_action): a one-shot poke, not a recording. The
    // keyboard wrote the action + its at-ms twin and pokes .agentAction; on cold
    // launch the same action is replayed via handlePendingHandoffIntent below.
    // Consume both keys, then hand off to the composer, which writes the result
    // and its own terminal agent_ready/agent_error (no native recording or
    // processing task is involved, so there's nothing to begin()/cleanup()).
    const runAgentAction = (trigger: string) => {
      const action = consumeKeyboardAgentAction();
      if (!action) return;
      if (__DEV__) {
        console.log(
          `[keyboard-handoff] agent action trigger=${trigger} session=${action.sessionId} requestId=${action.requestId}`,
        );
      }
      handleAgentAction(action, {
        setKeyboardStatus: (status, detail) => setKeyboardStatus(status as KeyboardStatus, detail),
        user: accountForJob(),
      }).catch((error) => {
        console.error('[keyboard-handoff] agent action failed:', error);
        setKeyboardStatus('agent_error', error instanceof Error ? error.message : 'agent_error');
      });
    };

    // Fallback for lost deep links: the keyboard stamps an intent timestamp on
    // every Activate tap. On cold launch `Linking.getInitialURL()` can resolve
    // null (and warm `url` events can occasionally be dropped), which today
    // means the app opens and silently does nothing. If a fresh intent exists
    // and no URL claimed it, synthesize the same handoff from the host info the
    // keyboard already stored in the App Group.
    const handlePendingHandoffIntent = (trigger: string) => {
      // Cold-start replay for a lost .agentAction poke. Independent of the
      // recording handoff below, so it runs before the activeRef guard: a
      // mid-flight recording must not swallow a queued regenerate. The freshness
      // (<15s) + one-shot clear both live in consumeKeyboardAgentAction.
      runAgentAction(`intent:${trigger}`);

      if (activeRef.current) return;
      const raw = AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_HANDOFF_INTENT_AT_MS);
      if (!raw) return;
      AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_HANDOFF_INTENT_AT_MS);
      const agent = raw.startsWith('agent:');
      const intentAtMs = Number(agent ? raw.slice('agent:'.length) : raw);
      const age = Date.now() - intentAtMs;
      if (!Number.isFinite(intentAtMs) || age < 0 || age > HANDOFF_INTENT_FRESH_MS) {
        return;
      }
      markTiming('handoff_intent_fallback');
      if (__DEV__) {
        console.log(`[keyboard-handoff] handoff intent fallback trigger=${trigger}`);
      }
      const hostBundle = AppGroupStorage.getItem('keyboard_return_bundle');
      const params = hostBundle
        ? `?source=keyboard-intent&hostBundle=${encodeURIComponent(hostBundle)}`
        : '?source=keyboard-intent';
      handleUrl(
        `openwhispr://${KEYBOARD_DICTATION_ROUTE}${params}${agent ? '&intent=agent-recording' : ''}`,
      );
    };

    const stoppedSub = addRecordingStoppedListener(
      async ({
        fileUri,
        fileName,
        mimeType,
        recordingFormat,
        jobId: stoppedJobId,
        fileSizeBytes,
        recordingDurationMs,
      }) => {
        const jobId = stoppedJobId?.trim() || readActiveJobId() || createKeyboardJobId();
        if (!isCurrentJob(jobId)) {
          if (__DEV__) {
            console.warn(`[keyboard-handoff] ignoring stale recording stopped jobId=${jobId}`);
          }
          return;
        }

        try {
          if (AppGroupStorage.takeAuthority.listBlocked().includes(jobId)) {
            cleanup({ resetStatus: false });
            return;
          }
        } catch {
          cleanup({ resetStatus: false });
          return;
        }

        let nativeContext: ReturnType<typeof decodeNativeKeyboardContext> | null;
        try {
          const raw = AppGroupStorage.takeAuthority.readContext(jobId);
          nativeContext = raw ? decodeNativeKeyboardContext(raw) : null;
        } catch {
          cleanup({ resetStatus: false });
          return;
        }

        // A recovered stop without an observed start has no trustworthy capture owner.
        const captureContext =
          dictationCaptureRef.current?.jobId === jobId ? dictationCaptureRef.current.context : null;
        setCurrentJobId(jobId);
        begin(jobId);
        markTiming('recording_stopped_event');
        setKeyboardStatus('transcribing');
        if (__DEV__) {
          console.log(
            `[keyboard-handoff] recording stopped fileSize=${fileSizeBytes ?? 'unknown'} durationMs=${
              recordingDurationMs ?? 'unknown'
            } format=${recordingFormat ?? 'unknown'} mime=${mimeType ?? 'unknown'} jobId=${jobId}`,
          );
        }
        writeTimingMetric('recording_file_size_bytes', fileSizeBytes);
        writeTimingMetric('recording_duration_ms', recordingDurationMs);
        writeTimingMetric('recording_format', recordingFormat);
        writeTimingMetric('recording_mime_type', mimeType);
        // Was this a cancel from the keyboard? If so, skip transcription entirely.
        const cancelRequested =
          AppGroupStorage.getItem(APP_GROUP_KEYS.KEYBOARD_CANCEL_REQUESTED) === '1';
        AppGroupStorage.removeItem(APP_GROUP_KEYS.KEYBOARD_CANCEL_REQUESTED);
        if (cancelRequested) {
          releaseLocalRecordingHold(jobId);
          cleanup();
          return;
        }
        useHandoffStore.getState().setTranscribing(true);
        const { addFailedTranscript, addTranscript } = useTranscriptStore.getState();
        let jobRoute: ReturnType<typeof readKeyboardInferenceRoute>;
        try {
          jobRoute = nativeContext?.route ?? readKeyboardInferenceRoute(jobId);
          if (!jobRoute) throw new Error('The recording route is unavailable.');
        } catch {
          setKeyboardStatus(
            'setup_required',
            'This recording could not be routed. Check AI Models, then record again.',
          );
          releaseLocalRecordingHold(jobId);
          cleanup({ resetStatus: false });
          return;
        }
        const provider = jobRoute.provider;
        const transcriptId = jobId;
        let attemptOrdinal = 0;
        const settleNativeSilence = (): boolean => {
          if (!nativeContext) return false;
          const disposition =
            provider === 'local'
              ? 'silence'
              : provider === 'cloud'
                ? AppGroupStorage.takeAuthority.classifyCloud(jobId, 0)
                : AppGroupStorage.takeAuthority.classifyProvider(jobId, 0);
          if (disposition !== 'silence') return false;
          AppGroupStorage.takeAuthority.recordVerdict(jobId, 0, { kind: 'silence' });
          const winner = AppGroupStorage.takeAuthority.readWinner(jobId);
          if (winner?.silent) {
            void releaseWinnerAudio(AppGroupStorage.takeAuthority, jobId, winner.version).catch(
              (error) => {
                if (__DEV__)
                  console.warn('[keyboard-handoff] could not release silent audio:', error);
              },
            );
            if (isCurrentJob(jobId)) flagNoSpeech();
            else cleanup({ resetStatus: false });
          } else cleanup({ resetStatus: false });
          return true;
        };
        const keyboardTone = nativeContext?.tone ?? readKeyboardToneSnapshot(jobId);
        const keyboardStyleRule = readKeyboardStyleRuleSnapshot(jobId) ?? undefined;
        const translationTarget = nativeContext
          ? (nativeContext.translationTarget ?? undefined)
          : (readKeyboardTranslationSnapshot(jobId) ?? undefined);
        let retainedAudioUrl: string | null = null;
        const keepEpoch = keptAudioEpoch();

        const flagNoSpeech = () => {
          releaseLocalRecordingHold(jobId);
          markTiming('no_speech_detected');
          setKeyboardStatus('no_speech');
          useHandoffStore.getState().setNoSpeechDetected(true);
          setTimeout(() => {
            useHandoffStore.getState().setNoSpeechDetected(false);
            cleanup();
          }, NO_SPEECH_DISPLAY_MS);
        };
        const discardJob = () => {
          clearKeyboardProviderRecovery(jobId);
          if (!retainedAudioUrl) return;
          deleteManagedTranscriptAudio(retainedAudioUrl).catch((error) => {
            if (__DEV__) {
              console.warn('[keyboard-handoff] failed to delete retained audio:', error);
            }
          });
        };

        // Agent job path: the recorded audio is a *spoken instruction*, not
        // dictation to insert. Transcribe it RAW (no cleanup, no snippets, no
        // history/pending-transcript write, no insert) and hand the
        // instruction to the composer, which writes the result and the terminal
        // agent_ready/agent_error status itself and validates job currency. As
        // with the normal path, endProcessingTask (via cleanup) is deferred to
        // the terminal path, so the keyboard never polls a stale agent_generating.
        const runAgentJob = async (job: KeyboardAgentJob): Promise<void> => {
          if (job.kind === 'compose' && !jobRoute.agentRoute) {
            if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
            setKeyboardStatus('agent_error', 'agent_setup_required');
            cleanup({ resetStatus: false });
            return;
          }
          try {
            markTiming('agent_transcribe_start');
            const agentApplied = applyStyleRuleToRequest(
              { language: getPreferredTranscriptionLanguage(), keyboardTone },
              keyboardStyleRule,
            );
            const transcription = await TranscriptionService.transcribe({
              ...jobRoute,
              audioUri: fileUri,
              provider,
              language: agentApplied.languageOverride
                ? agentApplied.language
                : nativeContext
                  ? (nativeContext.language ?? undefined)
                  : agentApplied.language,
              languageOverride: agentApplied.languageOverride,
              localModel: nativeContext?.localModel,
              fileName,
              mimeType,
              // A provider jobId saves the result for relaunch recovery, which
              // would bring the spoken instruction back as a dictation.
              ...(provider === 'byok' ? {} : { jobId }),
              requestContext: 'keyboard',
              purpose: 'dictation',
              keyboardTone,
            });
            writeTranscriptionMetrics(transcription);
            markTiming('agent_transcribe_done');
            clearKeyboardProviderRecovery(jobId);

            // Cancelled while transcribing: discard and return to idle.
            // consumeCancelDuringProcessing() already ran cleanup().
            if (consumeCancelDuringProcessing()) {
              if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
              return;
            }

            const instruction = transcription.text.trim();
            if (!instruction) {
              // Empty instruction ⇒ the same no_speech UX the normal path shows.
              // flagNoSpeech() owns the deferred cleanup().
              if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
              flagNoSpeech();
              return;
            }

            // A newer recording superseded this job while we transcribed: drop
            // silently. The newer job owns the agent-job key and the processing
            // lifecycle now, so don't clear the key and don't run cleanup —
            // mirrors the normal path's stale-final-transcript branch.
            if (!isCurrentJob(jobId)) {
              if (__DEV__) {
                console.warn(`[keyboard-handoff] dropping stale agent transcript jobId=${jobId}`);
              }
              return;
            }

            setKeyboardStatus('agent_generating');
            markTiming('agent_generating');
            // generateForJob writes the result + agent_ready/agent_error itself
            // and re-checks job currency before writing. Its config setter is
            // typed as (string, ...) since it lives outside this hook; it only
            // ever emits agent_ready/agent_error, both members of KeyboardStatus.
            await generateForJob(job, instruction, {
              setKeyboardStatus: (status, detail) =>
                setKeyboardStatus(status as KeyboardStatus, detail),
              agentRoute: jobRoute.agentRoute,
              user: accountForJob(),
            });
            if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
            cleanup({ resetStatus: false });
          } catch (error) {
            clearKeyboardProviderRecovery(jobId);
            if (isNoSpeechError(error)) {
              if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
              flagNoSpeech();
              return;
            }
            // Never leave the keyboard stuck at agent_generating: any transcribe
            // failure on the agent path surfaces as agent_error.
            console.error('[keyboard-handoff] agent transcription error:', error);
            setKeyboardStatus('agent_error', toFriendlyTranscriptionErrorMessage(error));
            if (readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
            cleanup({ resetStatus: false });
          }
        };
        let spokenDurationMs = normalizeSpokenDurationMs(recordingDurationMs);
        const addFailedKeyboardTranscript = async (error: unknown) => {
          if (!retainedAudioUrl) return;
          try {
            const failed = {
              id: transcriptId,
              ...(nativeContext ? { takeTracked: true } : {}),
              ...(isOfflineProfile(nativeContext?.profile) ? { localOnly: true } : {}),
              audioUrl: retainedAudioUrl,
              audioFileName: fileName,
              audioMimeType: mimeType,
              duration: recordingDurationMs ? recordingDurationMs / 1000 : undefined,
              ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
              provider,
              inferenceRoute: jobRoute.inferenceRoute,
              cleanupRoute: jobRoute.cleanupRoute,
              cleanupUnavailable: jobRoute.cleanupUnavailable,
              requestContext: 'keyboard',
              keyboardTone,
              keyboardStyleRule,
              translationTarget,
              jobId,
              errorMessage: toFriendlyTranscriptionErrorMessage(error),
            } as const;
            if (nativeContext) {
              await addFailedTranscript(failed, {
                mayWrite: () => {
                  try {
                    return !!AppGroupStorage.takeAuthority.readContext(jobId);
                  } catch {
                    return false;
                  }
                },
              });
            } else {
              await addFailedTranscript(failed);
            }
          } catch (failedRowError) {
            if (__DEV__) {
              console.warn(
                '[keyboard-handoff] failed to save retryable failed transcript:',
                failedRowError,
              );
            }
          }
        };

        // Null for normal dictation (no snapshot was taken at record-start) —
        // every branch below is keyed off this being non-null, so the normal
        // pipeline is unchanged. Read once and share with the VAD exit.
        const agentJob = readKeyboardAgentJob(jobId);

        try {
          if (nativeContext && !agentJob) {
            retainedAudioUrl = await AppGroupStorage.takeAuthority.retainAudio(
              jobId,
              fileUri,
              extensionForAudio({
                audioUrl: fileUri,
                audioFileName: fileName,
                audioMimeType: mimeType,
              }),
            );
          }
          markTiming('vad_start');
          const speechAnalysis = await analyzeSpeechActivity(fileUri, 'keyboard');
          markTiming('vad_done');
          if (speechAnalysis) {
            // Prefer exact audio-frame length from VAD over wall-clock recordingDurationMs.
            const analyzedDurationMs = normalizeSpokenDurationMs(speechAnalysis.durationMs);
            if (analyzedDurationMs !== undefined) {
              spokenDurationMs = analyzedDurationMs;
            }
            Object.entries(serializeSpeechActivityMetrics(speechAnalysis)).forEach(
              ([key, value]) => {
                writeTimingMetric(key, value);
              },
            );
            if (
              speechAnalysis.noSpeechLikely &&
              (!nativeContext || agentJob || provider === 'local')
            ) {
              if (__DEV__) {
                console.log(
                  `[keyboard-handoff] local VAD skipped transcription reason=${
                    speechAnalysis.reason ?? 'unknown'
                  }`,
                );
              }
              if (agentJob && readKeyboardAgentJob(jobId)) clearKeyboardAgentJob();
              if (nativeContext && !agentJob) {
                AppGroupStorage.takeAuthority.bindProvider(jobId, 0, provider);
                if (!settleNativeSilence())
                  throw new Error('The silent take is not yet confirmed.');
              } else {
                flagNoSpeech();
              }
              return;
            }
          }

          if (agentJob) {
            await runAgentJob(agentJob);
            return;
          }

          if (!nativeContext) {
            retainedAudioUrl = await retainTranscriptAudio(fileUri, {
              transcriptId,
              audioFileName: fileName,
              audioMimeType: mimeType,
            });
          }

          if (!retainedAudioUrl) throw new Error('The recorded audio could not be retained.');
          if (nativeContext) AppGroupStorage.takeAuthority.bindProvider(jobId, 0, provider);
          let transcribeStartedAt = Date.now();
          let cleanupStartedAt = Date.now();
          const runKeyboardAttempt = async (
            request: TranscriptionRequest,
            callbacks: Parameters<typeof transcribeAndCleanup>[1],
          ) => {
            if (!nativeContext?.profile?.fallback || !request.guardedTake)
              return transcribeAndCleanup(request, callbacks);
            const attempt = await runWithProfileFallback({
              id: jobId,
              request: request as TranscriptionRequest & {
                guardedTake: NonNullable<TranscriptionRequest['guardedTake']>;
              },
              profile: nativeContext.profile,
              authority: AppGroupStorage.takeAuthority,
              mayWrite: () => isCurrentJob(jobId),
              process: (next) => transcribeAndCleanup(next, callbacks),
              onFallbackAttempt: (next) => {
                attemptOrdinal = next;
              },
            });
            return attempt.result;
          };
          const processed = await runKeyboardAttempt(
            {
              audioUri: retainedAudioUrl,
              provider,
              inferenceRoute: jobRoute.inferenceRoute,
              cleanupRoute: jobRoute.cleanupRoute,
              cleanupUnavailable: jobRoute.cleanupUnavailable,
              language: nativeContext
                ? (nativeContext.language ?? undefined)
                : getPreferredTranscriptionLanguage(),
              fileName,
              mimeType,
              jobId,
              requestContext: 'keyboard',
              purpose: 'dictation',
              localModel: nativeContext?.localModel,
              cleanupEnabled: nativeContext?.cleanupEnabled,
              ...(nativeContext?.profile ? { profile: nativeContext.profile } : {}),
              guardedTake: nativeContext
                ? { takeId: jobId, attempt: 0, usageIdentity: nativeContext.usageIdentity }
                : undefined,
              keyboardTone,
              keyboardStyleRule,
              translationTarget,
            },
            {
              shouldCancel: isCancelRequested,
              onStage: (stage, details) => {
                if (stage === 'transcribing') {
                  transcribeStartedAt = Date.now();
                  setKeyboardStatus('transcribing');
                  markTiming('transcribe_start');
                  if (details?.fusedCleanup) {
                    markTiming('cleanup_start');
                    markTiming('transcribe_cleanup_start');
                  }
                  return;
                }
                // Translation follows cleanup; the keyboard keeps showing its cleaning state,
                // and cleanup's own timing is left as it was measured.
                if (stage === 'translating') {
                  setKeyboardStatus('cleaning');
                  markTiming('translate_start');
                  return;
                }

                cleanupStartedAt = Date.now();
                setKeyboardStatus('cleaning');
                markTiming('cleanup_start');
              },
              onTranscribeDone: (result) => {
                writeTranscriptionMetrics(result);
                markTiming('transcribe_done');
                if (result.fusedCleanup) {
                  markTiming('cleanup_done');
                  markTiming('transcribe_cleanup_done');
                }
                if (__DEV__) {
                  console.log(
                    `[keyboard-handoff] transcribe provider=${provider} endpoint=${
                      result.endpoint ?? 'local'
                    } fused=${result.fusedCleanup ? '1' : '0'} elapsedMs=${
                      Date.now() - transcribeStartedAt
                    } serverMs=${result.processingMs ?? 'unknown'} cleanupMs=${
                      result.cleanupMs ?? 'unknown'
                    } uploadMs=${result.uploadMs ?? 'unknown'} bodyBuildMs=${
                      result.bodyBuildMs ?? 'unknown'
                    }`,
                  );
                }
              },
              onCleanupDone: (result) => {
                if (!result.fusedCleanup) {
                  markTiming('cleanup_done');
                  writeTimingMetric('cleanup_elapsed_ms', Date.now() - cleanupStartedAt);
                }
                if (__DEV__) {
                  console.log(
                    `[keyboard-handoff] cleanup fused=${result.fusedCleanup ? '1' : '0'} elapsedMs=${
                      result.fusedCleanup
                        ? (result.cleanupMs ?? 'unknown')
                        : Date.now() - cleanupStartedAt
                    }`,
                  );
                }
              },
              onFusedCleanupFallback: (error) => {
                markTiming('fused_cleanup_fallback');
                if (__DEV__) {
                  console.warn(
                    '[keyboard-handoff] fused cleanup unavailable; using serial cleanup',
                    error,
                  );
                }
              },
            },
          );

          // Cancelled during transcription/cleanup: drop the result, stay idle.
          if (consumeCancelDuringProcessing()) {
            discardJob();
            return;
          }

          if (!processed.originalText.trim()) {
            if (nativeContext) {
              if (!settleNativeSilence()) throw new Error('The silent take is not yet confirmed.');
            } else {
              discardJob();
              flagNoSpeech();
            }
            return;
          }

          const finalText = processed.text;
          const trimmed = finalText.trim();
          if (!trimmed) {
            if (nativeContext) throw new Error('The processed take is empty.');
            discardJob();
            flagNoSpeech();
            return;
          }
          if (nativeContext) {
            const now = Date.now();
            const result = await settleKeyboardTake(
              AppGroupStorage.takeAuthority,
              {
                id: jobId,
                jobId,
                takeTracked: true,
                text: finalText,
                originalText: processed.originalText,
                run: processed.transcription.run,
                audioFileName: fileName,
                audioMimeType: mimeType,
                duration: processed.transcription.duration,
                provider: processed.transcription.provider,
                inferenceRoute: processed.transcription.inferenceRoute,
                cleanupRoute: processed.transcription.cleanupRoute,
                cleanupUnavailable: processed.transcription.cleanupUnavailable,
                cleanupWarning: processed.transcription.cleanupWarning,
                requestContext: 'keyboard',
                keyboardTone,
                translatedTo: processed.translatedTo,
                ...(isOfflineProfile(nativeContext.profile) ? { localOnly: true } : {}),
                createdAt: now,
                updatedAt: now,
                status: 'completed',
                retryCount: 0,
              },
              (id) => useTranscriptStore.getState().saveTakeWinner(id),
              () => isCurrentJob(jobId),
              processed.transcription.guardedTransferIds,
              attemptOrdinal,
            );
            if (result.copyError)
              console.warn('[keyboard-handoff] clipboard delivery refused:', result.copyError);
            if (result.staged && captureContext && !isOfflineProfile(nativeContext.profile)) {
              recordDictationCompleted({
                context: captureContext,
                captureId: jobId,
                words: countSpokenWords(processed.originalText),
                provider: processed.transcription.provider,
                source: 'keyboard',
                retranscribe: false,
              });
            }
            cleanup({ resetStatus: false });
            return;
          }
          if (!isCurrentJob(jobId)) {
            if (__DEV__) {
              console.warn(`[keyboard-handoff] dropping stale final transcript jobId=${jobId}`);
            }
            discardJob();
            return;
          }
          const delivered = writePendingTranscript(finalText, jobId);
          if (delivered && captureContext) {
            recordDictationCompleted({
              context: captureContext,
              captureId: jobId,
              words: countSpokenWords(processed.originalText),
              provider: processed.transcription.provider,
              source: 'keyboard',
              retranscribe: false,
            });
          }
          await Clipboard.setStringAsync(finalText);

          if (retainedAudioUrl && keepsSuccessfulAudio()) {
            await keepTakeAudio({
              id: transcriptId,
              sourceUri: retainedAudioUrl,
              fileName,
              mimeType,
              mayKeep: () => keptAudioEpoch() === keepEpoch,
            }).catch(() => undefined);
          }

          // Once the keyboard has the text, a failed history save must not keep the
          // recovery entry: its retry would repeat paid cleanup and insert the text again.
          await addTranscript({
            id: transcriptId,
            text: finalText,
            originalText: processed.originalText,
            run: processed.transcription.run,
            audioUrl: retainedAudioUrl,
            audioFileName: fileName,
            audioMimeType: mimeType,
            duration: processed.transcription.duration,
            ...(spokenDurationMs !== undefined ? { spokenDurationMs } : {}),
            provider: processed.transcription.provider,
            inferenceRoute: processed.transcription.inferenceRoute,
            cleanupRoute: processed.transcription.cleanupRoute,
            cleanupUnavailable: processed.transcription.cleanupUnavailable,
            cleanupWarning: processed.transcription.cleanupWarning,
            requestContext: 'keyboard',
            keyboardTone,
            keyboardStyleRule,
            translatedTo: processed.translatedTo,
            jobId,
          }).catch((error: unknown) => {
            if (!delivered) throw error;
            console.warn(
              '[keyboard-handoff] transcript delivered but not saved to history:',
              error,
            );
          });
          clearKeyboardProviderRecovery(jobId);
          cleanup({ resetStatus: false });
        } catch (error) {
          if (consumeCancelDuringProcessing()) {
            discardJob();
            return;
          }
          if (nativeContext) {
            if (
              isNoSpeechError(error) ||
              (error as { code?: unknown })?.code === 'GUARDED_PROVIDER_COMPLETION'
            ) {
              try {
                if (settleNativeSilence()) return;
              } catch (settlementError) {
                console.warn('[keyboard-handoff] could not settle silence:', settlementError);
              }
            }
            try {
              const failedProvider = attemptOrdinal === 0 ? provider : 'local';
              const disposition =
                failedProvider === 'local'
                  ? 'failure'
                  : failedProvider === 'cloud'
                    ? AppGroupStorage.takeAuthority.classifyCloud(jobId, attemptOrdinal)
                    : AppGroupStorage.takeAuthority.classifyProvider(jobId, attemptOrdinal);
              if (disposition === 'failure') {
                AppGroupStorage.takeAuthority.recordVerdict(jobId, attemptOrdinal, {
                  kind: 'failure',
                });
                const winner = AppGroupStorage.takeAuthority.readWinner(jobId);
                if (winner?.silent) {
                  await releaseWinnerAudio(
                    AppGroupStorage.takeAuthority,
                    jobId,
                    winner.version,
                  ).catch(() => false);
                  if (isCurrentJob(jobId)) flagNoSpeech();
                  else cleanup({ resetStatus: false });
                  return;
                }
                if (winner && (await useTranscriptStore.getState().saveTakeWinner(jobId))) {
                  cleanup({ resetStatus: false });
                  return;
                }
              }
            } catch (settlementError) {
              console.warn('[keyboard-handoff] could not settle failure:', settlementError);
            }
            await addFailedKeyboardTranscript(error);
            if (isCurrentJob(jobId))
              setKeyboardStatus('error', toFriendlyTranscriptionErrorMessage(error));
            cleanup({ resetStatus: false });
            return;
          }
          if (isNoSpeechError(error)) {
            discardJob();
            flagNoSpeech();
            return;
          }
          // Private mode with no on-device model. Never upload from the keyboard
          // without consent — surface a setup prompt the user resolves in the app.
          if (provider === 'local' && isLocalModelMissingError(error)) {
            await addFailedKeyboardTranscript(error);
            setKeyboardStatus('setup_required');
            cleanup({ resetStatus: false });
            return;
          }
          if (isProviderSetupError(error)) {
            await addFailedKeyboardTranscript(error);
            setKeyboardStatus('setup_required', toFriendlyTranscriptionErrorMessage(error));
            cleanup({ resetStatus: false });
            return;
          }
          // Handled + retryable: a failed row is saved and the keyboard shows its
          // "Try again" state, so log as a dev warning (not console.error) to avoid
          // a red LogBox toast for an expected condition like being offline.
          if (__DEV__) {
            console.warn('[keyboard-handoff] Transcription error:', error);
          }
          await addFailedKeyboardTranscript(error);
          setKeyboardStatus('error', toFriendlyTranscriptionErrorMessage(error));
          cleanup({ resetStatus: false });
        } finally {
          releaseLocalRecordingHold(jobId);
        }
      },
    );

    const errorSub = addRecordingErrorListener(({ message }) => {
      if (__DEV__) {
        console.warn('[keyboard-handoff] onRecordingError:', message);
      }
      // Native already stamped the terminal keyboard status (error or idle on pre-speech cancel)
      // and posted Darwin; only clean up JS session state and any pending agent job here.
      const activeJobId = readActiveJobId();
      if (activeJobId && readKeyboardAgentJob(activeJobId)) {
        clearKeyboardAgentJob();
      }
      releaseLocalRecordingHold(activeJobId);
      cleanup({ resetStatus: false });
    });

    const bgStartedSub = addBackgroundRecordingStartedListener(() => {
      const bgJobId = readActiveJobId();
      begin(bgJobId);
      let bgAgentJob: KeyboardAgentJob | null = null;
      if (bgJobId) {
        captureDictationForJob(bgJobId);
        try {
          if (!AppGroupStorage.takeAuthority.readContext(bgJobId)) {
            const tone = snapshotKeyboardTone(bgJobId);
            snapshotKeyboardStyleRule(bgJobId);
            const translationTarget = snapshotKeyboardTranslation(bgJobId, accountForJob());
            bgAgentJob = snapshotKeyboardAgentRequest(bgJobId);
            const route =
              readKeyboardInferenceRoute(bgJobId) ??
              snapshotKeyboardInferenceRoute(bgJobId, { assistant: !!bgAgentJob });
            bindKeyboardTakeContext(bgJobId, route, tone, translationTarget);
          }
        } catch {
          try {
            AppGroupStorage.takeAuthority.cancel(bgJobId);
          } catch (error) {
            console.warn('[keyboard-handoff] Could not cancel an unprepared take:', error);
          }
          cleanup({ resetStatus: false });
          AppGroupStorage.stopNativeRecording();
          return;
        }
      }
      markTiming('background_recording_started');
      setKeyboardStatus('recording');
      // Raise the Dynamic Island pill from the app while it's foreground — iOS
      // only allows *starting* a Live Activity from the foreground. This covers
      // in-app dictation (records in place) and the handoff redirect that just
      // brought us active. Idempotent with the redirect's own startSession().
      // Pure background dictation (warm mic, no app switch) can't start one and
      // would need push-to-start; an already-running session activity still
      // flips to "recording" via the native status observer.
      if (AppState.currentState === 'active') {
        LiveActivity.startSession();
      }
      acquireLocalRecordingHold(bgJobId);
      prepareLocalModelIfNeeded({
        prewarmCleanup: AppState.currentState === 'active' && !bgAgentJob,
      });
    });

    const statusSub = addKeyboardStatusChangedListener((event) => {
      if (!event.hasOrphanedRawTranscript) return;
      runOrphanCleanup(`status_event:${event.trigger ?? event.status ?? 'unknown'}`);
    });

    // Warm-path regenerate poke: the keyboard posts .agentAction after writing
    // the action key. Consume + hand to the composer. Cold-start replay of a
    // dropped poke is handled by handlePendingHandoffIntent.
    const agentActionSub = addAgentActionListener(() => runAgentAction('poke'));

    // Native hotkeys also wait for local startup, so their start event snapshots
    // the same restored preferences as a URL handoff. Auth can still be in flight.
    releaseStartupRef.current = (): void => {
      if (!mounted || !startupReadyRef.current || startupReleased) return;
      startupReleased = true;
      const url = pendingUrl;
      pendingUrl = null;
      if (url) {
        if (isCancelRequested()) cleanup();
        else handleUrl(url);
      }
      // A URL creates its new job first, superseding any native request queued during startup.
      AppGroupStorage.markHotkeyJsReady();
    };
    releaseStartupRef.current();

    runOrphanCleanup('mount');
    const orphanPoll = setInterval(() => {
      runOrphanCleanup('watchdog');
    }, 15_000);

    const urlSub = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        runOrphanCleanup('app_state_active');
        handlePendingHandoffIntent('app_state_active');
      }
    });

    Linking.getInitialURL()
      .then((url) => {
        if (mounted && url) handleUrl(url);
      })
      .catch((error) => {
        console.warn('[keyboard-handoff] Failed to read initial URL:', error);
      })
      .finally(() => {
        if (!mounted) return;
        // Cold launch where the deep link was lost: the URL above (when
        // delivered) consumes the intent first, making this a no-op.
        handlePendingHandoffIntent('initial_url');
        useHandoffStore.getState().setCheckingInitialUrl(false);
      });

    return () => {
      mounted = false;
      pendingUrl = null;
      releaseStartupRef.current = null;
      releaseLocalRecordingHold();
      stoppedSub?.remove();
      errorSub?.remove();
      bgStartedSub?.remove();
      statusSub?.remove();
      agentActionSub?.remove();
      AppGroupStorage.removeItem(APP_GROUP_KEYS.HOTKEY_JS_READY_AT_MS);
      urlSub.remove();
      appStateSub.remove();
      clearInterval(orphanPoll);
    };
  }, []);

  useEffect(() => {
    releaseStartupRef.current?.();
  }, [startupReady]);
}
