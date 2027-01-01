import type {
  InferenceScope,
  InferenceSelection,
  InferenceRoute,
  MobileInferenceScope,
} from '@/lib/mobileProviders';
import type { KeyboardStyleRule } from '@/lib/keyboardStyleRules';
import type { LocalModelKey } from '@/lib/localModelCatalog';
import type { ResolvedProfile, StoredDictationProfiles } from '@/lib/dictationProfiles';

export type { KeyboardStyleRule } from '@/lib/keyboardStyleRules';

export type ProcessingMode = 'cloud' | 'private' | 'providers';
export type TranscriptionProvider = 'local' | 'cloud' | 'byok';

export type RunStage = 'transcription' | 'cleanup' | 'translation';
export interface RunRecord {
  speechModel?: string;
  textModel?: string;
  translationModel?: string;
  transcribeMs?: number;
  cleanupMs?: number;
  translateMs?: number;
  fallbacks?: { stage: RunStage; reason: string }[];
}
export type KeyboardTone = 'default' | 'formal' | 'casual' | 'very_casual' | 'excited' | 'raw';
// 'other': a language the keyboard has no word list for, typed without suggestions or autocorrect.
// 'fr_CH': the same, with è, é and à on keys of their own ('fr' is French with typing help).
export type KeyboardTypingLanguage =
  | 'en'
  | 'de'
  | 'es'
  | 'fr'
  | 'ru'
  | 'uk'
  | 'fr_CH'
  | 'zh'
  | 'other';
export type KeyboardTypingLayout = 'qwerty' | 'qwertz' | 'qwertz_no_umlauts' | 'azerty';
export type InferenceMode = 'openwhispr' | 'local' | 'providers';
export type AppearancePreference = 'system' | 'light' | 'dark';

export interface UserConfig {
  appearance?: AppearancePreference;
  inference?: Partial<Record<InferenceScope, InferenceSelection>>;
  rememberedInference?: Partial<Record<InferenceScope, Record<string, InferenceSelection>>>;
  // Workflows set automatically, by Local Mode holding them on this iPhone or a dictation change
  // keeping them where they ran, as opposed to ones the user chose on their own page; a dictation
  // change keeps these and only onboarding releases them.
  pinnedInference?: MobileInferenceScope[];
  // Set once a config follows Local Mode's OpenWhispr Cloud defaults for uploads and cleanup. New
  // installs start with it; older configs get it from localModeUpgradeConfig at launch.
  localModeUpgraded?: boolean;
  // Set once note chat has its own selection, copied from the voice assistant's it used to share.
  // New installs start with it; older configs get it from noteChatSplitConfig at launch.
  noteChatSplit?: boolean;
  // Set once note formatting follows its own selection in Local Mode instead of running on this
  // iPhone. New installs start with it; older configs get it from notesLocalModeSplitConfig.
  notesLocalModeSplit?: boolean;
  defaultMode: ProcessingMode;
  cleanupEnabled?: boolean;
  // A successful dictation's recording stays on this phone for seven days when this is not false.
  keepSuccessfulAudio?: boolean;
  autoGenerateNoteTitle?: boolean;
  autoLearnCorrections?: boolean;
  preferredLanguage?: string;
  languages?: string[];
  // The dictation languages the language screen saved, preferred first; once set it overrides
  // `preferredLanguage` and `languages` for dictation only; uploads and meetings still go by those
  // two. `languages` stays the onboarding answer.
  dictationLanguages?: string[];
  // The user's own words to the speech model, sent where its API takes a prompt.
  speechPrompt?: string;
  // The profiles app dictation can run with and the one in use; absent keeps today's settings.
  dictationProfiles?: StoredDictationProfiles;
  cloudBackupEnabled?: boolean;
  usageAnalyticsEnabled?: boolean;
  // Its own key, so dismissing the old notes-list voice card doesn't also hide this.
  voiceSetupBannerDismissedAt?: string;
  // One-time Parakeet nudges on the Home banner: pick a language to unlock the
  // faster on-device model / download the faster model for a qualifying language.
  parakeetAutoLanguageNudgeDismissedAt?: string;
  parakeetUpgradeNudgeDismissedAt?: string;
  // One-time Home nudge toward the hardware-keyboard dictation shortcut, shown
  // the first time a hardware keyboard is attached.
  hardwareKeyboardNudgeDismissedAt?: string;
  // One-time Home nudge asking active users to star the open-source repo on GitHub.
  githubStarNudgeDismissedAt?: string;
  // When Apple's rating prompt was last requested (src/lib/appReview.ts).
  appReviewRequestedAt?: string;
  wrapped2026BannerDismissedAt?: string;
  keyboardTone?: KeyboardTone;
  // User-created keyboard style rules (custom instructions, preset tones, raw mode, overrides).
  keyboardStyleRules?: KeyboardStyleRule[];
  // Active custom rule id when one is selected instead of a built-in keyboardTone; null/unset = tone.
  activeKeyboardStyleRuleId?: string | null;
  // Language code the keyboard translates dictation into; null or unset is Off.
  keyboardTranslationTarget?: string | null;
  // Records and transcribes in the keyboard, without opening the app. Unset is on; read it
  // through keyboardDirectDictationEnabled.
  keyboardDirectDictation?: boolean;
  // The voice assistant in the keyboard tries to pause other audio for the take instead of
  // handing off to the app (snapshot `pauseOtherAudio`). Unset is on; read it through
  // keyboardDirectPauseAudioEnabled. Ordinary dictation on current builds ignores it and reads
  // the App Group's `pause_other_audio`; compatible older binaries still use it for both.
  keyboardDirectPauseAudio?: boolean;
  // The keyboard's typing help (src/lib/keyboardTypingSync.ts), apart from the dictation language.
  // Unset or null follows the device's languages / the typing language; haptics and word
  // suggestions default on, and left-handed mode defaults off.
  keyboardTypingLanguage?: KeyboardTypingLanguage | null;
  keyboardTypingLayout?: KeyboardTypingLayout | null;
  keyboardHapticsEnabled?: boolean;
  keyboardSuggestionsEnabled?: boolean;
  keyboardLeftHandedMode?: boolean;
  // Apple Foundation Models local generation for notes. Default on; users can
  // disable it from AI Models.
  appleLocalIntelligenceEnabled?: boolean;
  // Voice assistant: the keyboard's compose wand (Cloud and Bring Your Own Key, default on)
  dictationAgentEnabled?: boolean;
  // Note chat, which once shared dictationAgentEnabled's switch (saved apart by noteChatSplitConfig).
  noteChatEnabled?: boolean;
  dictationAgentName?: string;
  dictationAgentShareContext?: boolean;
  // The voice assistant may look up the user's notes and calendar for what it writes. Unset is on;
  // read it through dictationAgentUsesNotes, which also says where it can't apply.
  dictationAgentUseNotes?: boolean;
}

export function inferenceToProcessingMode(mode: InferenceMode): ProcessingMode {
  return mode === 'local' ? 'private' : mode === 'providers' ? 'providers' : 'cloud';
}

export interface TextInferenceSnapshot {
  cleanupRoute?: InferenceRoute;
  agentRoute?: InferenceRoute;
  cleanupUnavailable?: string;
  agentUnavailable?: string;
}

// Dictation and uploads only take the cleanup route; the voice assistant's route belongs to the
// keyboard's wand jobs.
export type CleanupInferenceSnapshot = Pick<
  TextInferenceSnapshot,
  'cleanupRoute' | 'cleanupUnavailable'
>;

export interface Transcript extends CleanupInferenceSnapshot {
  cleanupWarning?: string;
  inferenceRoute?: Extract<InferenceRoute, { mode: 'providers' }>;
  id: string;
  text: string;
  originalText?: string;
  run?: RunRecord;
  takeWinnerVersion?: string;
  takeTracked?: boolean;
  createdAt: number;
  updatedAt: number;
  audioUrl?: string;
  audioFileName?: string;
  audioMimeType?: string;
  duration?: number;
  /** Measured recording length in ms (distinct from provider-reported `duration`). */
  spokenDurationMs?: number;
  provider: TranscriptionProvider;
  /**
   * Recorded for the keyboard's Local engine, which promises the take never leaves this iPhone:
   * Retry stays On-Device whatever mode is on now, and fails rather than uploading.
   */
  localOnly?: boolean;
  status?: 'completed' | 'failed';
  errorMessage?: string;
  requestContext?: 'keyboard' | 'recording' | 'file';
  keyboardTone?: KeyboardTone;
  // Frozen custom style rule for a keyboard dictation, preserved for History retry.
  keyboardStyleRule?: KeyboardStyleRule;
  // The language the text was translated into; unset when it wasn't.
  translatedTo?: string;
  // On a failed keyboard row, the target the dictation was recorded with, so a retry from History
  // translates it the same way.
  translationTarget?: string;
  jobId?: string;
  retryCount?: number;
  cloudId?: string;
  clientTranscriptionId?: string;
  syncedAt?: number;
  syncRejected?: boolean;
}

export interface ReasoningRequest {
  inferenceScope?: InferenceScope;
  inferenceRoute?: InferenceRoute;
  text: string;
  model?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  // When systemPrompt is omitted, the API resolves the cleanup prompt via
  // openwhispr-api/lib/prompts.ts: `language` is the spoken dictation language,
  // and `locale` is the UI locale (omitted on English-only Mobile).
  language?: string;
  locale?: string;
  customDictionary?: string[];
  // Teammates' words (at most 200, 2,000 characters), kept apart from the
  // personal customDictionary: the API and the prompts built here quote them as
  // data. Omitted when empty, so a personal-only request is what it always was.
  sharedDictionary?: string[];
  // Keyboard dictation tone. Sent only for keyboard cleanup with a non-default
  // tone; the API appends a matching instruction in cleanup mode unless a
  // custom prompt is set.
  tone?: KeyboardTone;
  // Custom style instruction from an active keyboard style rule; overrides global customPrompt.
  customStyle?: string;
  // True when tone/style comes from an explicit keyboard style rule (wins over global customPrompt).
  fromStyleRule?: boolean;
  // User's custom cleanup prompt, sent as a TEMPLATE: the API substitutes
  // {{agentName}} and still appends language and dictionary, but no tone.
  // Ignored when systemPrompt is set.
  customPrompt?: string;
  // Fills {{agentName}} in the cleanup prompt, which keeps the assistant's name
  // as dictated words.
  agentName?: string;
  routing?: ReasoningRoutingOptions;
  // On-device cleanup only: English names of languages heard in the transcript, possibly not all of
  // them, empty when they couldn't be told. The stock prompt built here names them as hints; nothing
  // checks the language of the model's reply. Never sent to Cloud.
  spokenLanguages?: string[];
  // Tells the Cloud route what the systemPrompt is for. Omitted for every other caller.
  purpose?: 'translation';
  // A dictation profile's cleanup: its prompt is one user message, tone never joins it, and on
  // Apple Intelligence the reply must keep the take's language and scripts. Ignored with systemPrompt.
  profile?: ProfileCleanup;
}

export interface ProfileCleanup {
  prompt: string;
  reasoningEffort?: string;
  customJson?: string;
}

export interface ReasoningResponse {
  text: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface ReasoningRoutingOptions {
  isPrivateNote?: boolean;
  allowCloudFallback?: boolean;
  // The provider route is the one the user saved for this workflow, which is their
  // consent to send it this content, even in On-Device mode.
  sendToChosenProvider?: boolean;
}

export type LocalReasoningStatus =
  | 'ready'
  | 'disabled'
  | 'unavailable'
  // This iPhone can never run Apple Intelligence, or not on its iOS version.
  | 'unsupportedDevice'
  | 'unsupportedOS'
  | 'appleIntelligenceOff'
  | 'modelNotReady'
  // Apple Intelligence doesn't support the iPhone's language, which Settings can change.
  | 'unsupportedLanguage';

export interface LocalReasoningReadiness {
  status: LocalReasoningStatus;
  contextSize?: number;
  tokenCounting?: boolean;
  // The iPhone's language, named for unsupportedLanguage.
  deviceLanguage?: string;
}

export type LocalReasoningErrorCode =
  | 'APPLE_LLM_GUARDRAIL'
  | 'APPLE_LLM_CONTEXT_LIMIT'
  | 'APPLE_LLM_OUTPUT_LIMIT'
  | 'APPLE_LLM_RATE_LIMITED'
  | 'APPLE_LLM_UNAVAILABLE'
  | 'APPLE_LLM_UNSUPPORTED_LANGUAGE'
  | 'APPLE_LLM_FAILED'
  | 'APPLE_LLM_CANCELLED'
  | 'LOCAL_CONTEXT_LIMIT'
  | 'LOCAL_REASONING_UNAVAILABLE';

export interface MeetingActionItem {
  text: string;
  owner?: string | null;
}

export interface StructuredMeetingNotes {
  summary: string;
  keyDiscussionPoints: string[];
  decisions: string[];
  actionItems: MeetingActionItem[];
  followUps: string[];
}

// What the audio is for. /api/transcribe applies org policy to it instead of
// inferring it from requestContext, where 'recording' would fit a meeting too.
export type AudioPurpose = 'dictation' | 'meeting' | 'upload';

export interface TranscriptionRequest extends CleanupInferenceSnapshot {
  inferenceRoute?: Extract<InferenceRoute, { mode: 'providers' }>;
  audioUri: string;
  provider: TranscriptionProvider;
  /** True for takes that must never leave this iPhone (e.g. keyboard Local Mode retries). */
  localOnly?: boolean;
  language?: string;
  /** Explicit rule language override for local engine routing (null = explicit auto). */
  languageOverride?: string | null;
  /** Regional language code for fused cloud cleanup (null = explicit auto). */
  cleanupLanguage?: string | null;
  fileName?: string;
  mimeType?: string;
  jobId?: string;
  clientTranscriptionId?: string;
  /** Set by the take's owner when it moved the speech stage to the Offline model; goes in the run record. */
  speechFallbackReason?: string;
  /** True once the History row behind this request is gone; read immediately before each send. */
  sourceGone?: () => boolean;
  guardedTake?: {
    takeId: string;
    attempt: number;
    fallbackSourceTransferId?: string;
    usageIdentity?: { userId: string; isAnonymous: boolean } | null;
  };
  localModel?: LocalModelKey | null;
  cleanupEnabled?: boolean;
  requestContext?: 'keyboard' | 'recording' | 'file';
  purpose?: AudioPurpose;
  // Per-job snapshot of the keyboard tone taken at record-start. Threaded to
  // cleanup; never re-read live. Only set for keyboard dictation.
  keyboardTone?: KeyboardTone;
  // Per-job snapshot of the active keyboard custom style rule taken at record-start.
  keyboardStyleRule?: KeyboardStyleRule;
  // Per-job snapshot of the keyboard translation target taken at record-start; absent is Off.
  // Only set for keyboard dictation.
  translationTarget?: string;
  timeoutSeconds?: number;
  // The dictation profile this take runs with, fixed at record start like its route. Absent for
  // uploads, notes, chat and the keyboard assistant, which keep their own settings.
  profile?: ResolvedProfile;
}

export interface TranscriptionResponse extends CleanupInferenceSnapshot {
  guardedTransferIds?: string[];
  run?: RunRecord;
  cleanupWarning?: string;
  inferenceRoute?: Extract<InferenceRoute, { mode: 'providers' }>;
  text: string;
  originalText?: string;
  duration: number;
  provider: TranscriptionProvider;
  endpoint?: string;
  cleanupApplied?: boolean;
  fusedCleanup?: boolean;
  processingMs?: number;
  cleanupMs?: number;
  uploadMs?: number;
  bodyBuildMs?: number;
  fileSizeBytes?: number;
  mimeType?: string;
  serverTiming?: Record<string, string | number | boolean | null>;
  /** Present only when word or segment timestamps were requested (meeting path). t0/t1 in centiseconds. */
  segments?: WhisperSegment[];
  /** Granularity of `segments` when present: per-word tokens vs utterance-level segments. */
  segmentGranularity?: 'word' | 'utterance';
  /** Set only when `text` is a translation into this language. */
  translatedTo?: string;
}

/** Raw whisper.rn segment. t0/t1 are CENTISECONDS (hundredths of a second). */
export interface WhisperSegment {
  text: string;
  t0: number;
  t1: number;
  /**
   * Set on per-token segments (local Whisper with word timestamps): false for a token that
   * continues the word before it. Absent on segments that are whole words or utterances.
   */
  startsWord?: boolean;
}

// Auth types
export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  emailVerified: boolean;
}

// Note types
export type NoteType = 'personal' | 'meeting' | 'upload';
export type { Note, Folder, Action, NoteUpdate, ActionUpdate } from '@/data';
export type { TranscriptionStatus } from '@/lib/diarization/diarizer';

// Dictionary types
export type DictionaryWords = string[];

// Referral types
export interface ReferralStats {
  referralCode: string;
  referralLink: string;
  totalReferrals: number;
  completedReferrals: number;
  totalMonthsEarned: number;
  referrals: ReferralEntry[];
}

export interface ReferralEntry {
  id: string;
  email: string;
  name: string;
  status: 'pending' | 'completed' | 'rewarded';
  created_at: string;
  words_used: number;
}

export interface ReferralInvite {
  id: string;
  recipientEmail: string;
  status: 'sent' | 'opened' | 'converted' | 'failed';
  sentAt: string;
}
