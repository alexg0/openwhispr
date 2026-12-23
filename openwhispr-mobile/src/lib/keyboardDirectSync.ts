import { AppGroupStorage, APP_GROUP_KEYS } from '../../modules/app-group-storage/src';
import { mirrorPauseOtherAudio } from '@/lib/warmMicSettings';
import {
  localModelKeyForParakeetVersion,
  type LocalEngineChoice,
} from '@/services/transcription/localEngine';
import { DEFAULT_TRANSLATE_PROMPT } from '@/config/prompts/registry';
import { capDictionaryForLocalGguf } from '@/lib/localCleanupCatalog';
import { composerPromptParts, type ComposerPromptParts } from '@/services/agent/composerPrompt';
import { buildProviderPrompt } from '@/services/reasoning/buildProviderPrompt';
import {
  gatherKeyboardDirectInputs,
  subscribeKeyboardDirectInputs,
} from '@/lib/keyboardDirectInputs';

export type KeyboardDirectDisabledReason =
  | 'setting_off'
  | 'signed_out'
  | 'not_cloud'
  | 'custom_prompt'
  | 'policy'
  | 'word_limit'
  // Local Mode resolves to Whisper, which the keyboard can't run.
  | 'local_engine_unsupported'
  // Local Mode with no model installed.
  | 'local_model_missing';

export type KeyboardLocalModel = 'openwhispr-ribbon-1' | 'parakeet-v2' | 'parakeet-v3';

export interface KeyboardAppleCleanupConfig {
  instructions: string;
  required: boolean;
  customPrompt?: boolean;
  tones?: Record<string, string>;
}

/**
 * What the keyboard reads from the App Group (`keyboard_direct_config`) to dictate without the
 * app: plugins/keyboard-extension/ios/DirectDictationConfig.swift decodes it. Keep the keys and
 * `version` in step with that file.
 */
export interface KeyboardDirectConfig {
  version: 3;
  enabled: boolean;
  disabledReason: KeyboardDirectDisabledReason | null;
  /**
   * The active profile cannot be dictated under in the keyboard (it sets cleanup options or
   * request JSON, or its route is one the keyboard cannot send), so the keyboard hands every
   * dictation to the app, which runs the profile. Only the voice assistant's wand stays in place,
   * on the route it has with no profile.
   */
  dictationHandoff?: true;
  engine: 'cloud' | 'local';
  /** Set only when the keyboard transcribes on this iPhone, so null whenever the path is off. */
  local: { model: KeyboardLocalModel; languageHint: string | null } | null;
  userId: string | null;
  apiBaseUrl: string;
  appVersion: string | null;
  language: string | null;
  cleanup: {
    enabled: boolean;
    language: string | null;
    toneApplies: boolean;
    /** The user's cleanup prompt as a template; with one the keyboard cleans up in a request of its own. */
    customPrompt: string | null;
    /** Fills `{{agentName}}` in `customPrompt`, so set only beside one. */
    agentName: string | null;
  };
  /**
   * Set when the keyboard may run Apple Intelligence (`FoundationModels`) cleanup on device.
   * `required: false` for Local Mode default prompt (falls back to raw if unavailable on device);
   * `required: true` for custom prompts or Cloud speech + On-Device cleanup (keyboard stands down
   * to the app if Apple Intelligence is unavailable on device).
   */
  appleCleanup: KeyboardAppleCleanupConfig | null;
  dictionary: { personal: string[]; shared: string[]; prompt: string };
  /** The user's written speech prompt. OpenWhispr Cloud isn't sent it: only `dictionary.prompt`. */
  speechPrompt: string;
  snippets: { trigger: string; replacement: string }[];
  /** `prompt` carries `{{targetLanguage}}`; the keyboard fills in the label of its target. */
  translation: { enabled: boolean; prompt: string };
  /**
   * Set when the keyboard may run the voice assistant itself: it transcribes the spoken
   * instruction and calls /api/agent/stream with these prompt parts. Null keeps the handoff.
   */
  assistant: { prompt: ComposerPromptParts } | null;
  /**
   * The voice assistant records in the keyboard while other audio plays, pausing it for the
   * take, instead of handing off to the app. Dictation reads its own stored switch instead.
   */
  pauseOtherAudio: boolean;
}

export interface KeyboardDirectInputs {
  settingEnabled: boolean;
  /** The assistant's pause choice (`keyboardDirectPauseAudio`). */
  pauseOtherAudio: boolean;
  /** The signed-in real account's id; null for a guest, an anonymous session or nobody. */
  userId: string | null;
  hasSessionCookie: boolean;
  /** The dictation route as the app would snapshot it; null when no route can be built. */
  route: {
    provider: 'cloud' | 'byok' | 'local';
    cleanupMode: 'openwhispr' | 'local' | 'providers' | null;
    cleanupUnavailable: boolean;
  } | null;
  /** Cleanup as this take would run it: off when the active profile's cleanup is None. */
  cleanupEnabled: boolean;
  /** Cleanup with no profile, which the wand's eligibility reads. */
  baseCleanupEnabled?: boolean;
  /**
   * The active profile sets a cleanup prompt, effort, temperature or request JSON. The keyboard
   * sends none of them, so such a take goes to the app, which runs it under the profile.
   */
  profileNeedsApp?: boolean;
  /** A profile is in effect, so `route` is the profile's rather than the AI Models one. */
  profileActive?: boolean;
  /**
   * The route the same dictation takes with no profile. The wand rides on it, never on a
   * profile's speech or cleanup choice, so selecting a profile cannot switch the wand off.
   */
  baseRoute?: KeyboardDirectInputs['route'];
  customCleanupPrompt: boolean;
  /** Active custom cleanup prompt text, used when building Apple Intelligence instructions. */
  customCleanupPromptText?: string;
  /** The built-in Offline profile's prompt, which the app runs instead of any global prompt. */
  profileCleanupPrompt?: string;
  /**
   * Raw preferred cleanup language (preserving regional variants like `en-GB` or `zh-TW`),
   * matching `cleanupTranscript.ts`. Falls back to `language` when omitted.
   */
  cleanupLanguage?: string | null;
  /** Dictation assistant name substituted into `{{agentName}}` in cleanup prompts. */
  cleanupAgentName?: string;
  /** True when the installed iOS native keyboard extension supports Apple Intelligence cleanup. */
  supportsAppleCleanup?: boolean;
  /** True when the user has Apple Intelligence local reasoning enabled on iOS. */
  appleIntelligenceEnabled?: boolean;
  cloudTranscriptionAllowed: boolean;
  overWordLimit: boolean;
  apiBaseUrl: string;
  appVersion: string | null;
  language: string | null;
  toneApplies: boolean;
  dictionary: { personal: string[]; shared: string[]; prompt: string };
  speechPrompt: string;
  snippets: { trigger: string; replacement: string }[];
  /** The on-device engine a Local Mode dictation resolves to; null until it has been read. */
  localEngine: LocalEngineChoice | null;
  /** The single selected language for Ribbon 1 / Parakeet's decoder hint; null for none or several. */
  localLanguageHint: string | null;
  /** `isTranslationApplicable` for the dictation route, as the keyboard's Translate menu sees it. */
  translationApplies: boolean;
  /**
   * The voice assistant as the keyboard may run it. `onCloud`: it is switched on and runs on
   * OpenWhispr Cloud for a signed-in account, the only route the keyboard can send. The words
   * and language are the ones the app's composer puts in its prompt.
   */
  assistant: {
    onCloud: boolean;
    dictionary: { personal: string[]; shared: string[] };
    language: string | null;
  };
}

function resolveCustomCleanupPrompt(inputs: KeyboardDirectInputs): string | undefined {
  const raw = inputs.customCleanupPromptText;
  if (!raw?.trim()) return undefined;
  const agentName = inputs.cleanupAgentName?.trim() ?? '';
  const expanded = raw.replace(/\{\{agentName\}\}/g, (): string => agentName).trim();
  return expanded ? raw : undefined;
}

const TRANSCRIPT_FOLLOWS = 'The transcript is in the next message.';

function canUseKeyboardAppleCleanup(inputs: KeyboardDirectInputs): boolean {
  if (!inputs.cleanupEnabled || !inputs.appleIntelligenceEnabled) return false;
  if (inputs.route?.cleanupMode !== 'local' || inputs.route.cleanupUnavailable) return false;
  if (inputs.customCleanupPrompt && !resolveCustomCleanupPrompt(inputs)) return false;
  return true;
}

function canRequireKeyboardAppleCleanup(inputs: KeyboardDirectInputs): boolean {
  return Boolean(inputs.supportsAppleCleanup) && canUseKeyboardAppleCleanup(inputs);
}

function buildAppleCleanupConfig(
  inputs: KeyboardDirectInputs,
  local: boolean,
): KeyboardAppleCleanupConfig | null {
  if (!canUseKeyboardAppleCleanup(inputs)) return null;
  // The built-in Offline prompt is the default cleanup, which types the recognizer's text (the app
  // does the same); only a prompt the user wrote reaches Apple's model.
  if (inputs.profileCleanupPrompt) return null;
  const required = !local || inputs.customCleanupPrompt;
  if (required && !inputs.supportsAppleCleanup) return null;

  const { personal, shared } = capDictionaryForLocalGguf(inputs.dictionary);
  const cleanupLanguage =
    inputs.cleanupLanguage !== undefined ? inputs.cleanupLanguage : inputs.language;
  if (inputs.profileCleanupPrompt) {
    // The app sends this prompt whole as the message, with the dictionary after it and no language
    // line or tone. The keyboard's cleaner takes the transcript as its own message, so the prompt's
    // transcript block names it instead of repeating it.
    const { text } = buildProviderPrompt({
      text: TRANSCRIPT_FOLLOWS,
      profile: { prompt: inputs.profileCleanupPrompt },
      customDictionary: personal.length > 0 ? personal : undefined,
      sharedDictionary: shared.length > 0 ? shared : undefined,
    });
    return { instructions: text.trim(), required };
  }
  const { systemPrompt } = buildProviderPrompt({
    text: '',
    language: cleanupLanguage ?? undefined,
    customDictionary: personal.length > 0 ? personal : undefined,
    sharedDictionary: shared.length > 0 ? shared : undefined,
    customPrompt: inputs.customCleanupPrompt ? resolveCustomCleanupPrompt(inputs) : undefined,
    agentName: inputs.cleanupAgentName,
  });
  const instructions = systemPrompt.trim();
  if (!instructions) return null;

  // Match `transcribeAndCleanup.ts` (`cleanupToneForRequest`): tones are a Cloud cleanup option
  // and On-Device cleanup never takes one, so keyboard and app behave identically.
  return {
    instructions,
    required,
    ...(inputs.customCleanupPrompt ? { customPrompt: true } : {}),
  };
}

// The keyboard sends one fused /api/transcribe request, so it may only take dictations the app
// itself would send that way: Cloud transcription with cleanup off, OpenWhispr Cloud cleanup, or
// on-device Apple Intelligence cleanup on builds that run it inside the keyboard.
function sendsLikeTheApp(inputs: KeyboardDirectInputs): boolean {
  const { route, cleanupEnabled } = inputs;
  if (route?.provider !== 'cloud') return false;
  if (!cleanupEnabled) return true;
  if (route.cleanupMode === 'openwhispr' && !route.cleanupUnavailable) return true;
  return canRequireKeyboardAppleCleanup(inputs);
}

function isLocal(inputs: KeyboardDirectInputs): boolean {
  return inputs.route?.provider === 'local';
}

// A Local take never reaches the network, so neither the session cookie nor anything the server
// enforces (policy, word limits) applies. The account is still required: a guest keeps the
// handoff. Default cleanup runs via Apple Intelligence when available (falling back to raw text);
// a custom cleanup prompt keeps the handoff unless this build can run Apple Intelligence in the
// keyboard.
function localDisabledReason(inputs: KeyboardDirectInputs): KeyboardDirectDisabledReason | null {
  if (!inputs.userId) return 'signed_out';
  switch (inputs.localEngine?.engine) {
    case 'parakeet':
      return inputs.cleanupEnabled &&
        inputs.customCleanupPrompt &&
        !canRequireKeyboardAppleCleanup(inputs)
        ? 'custom_prompt'
        : null;
    case 'whisper':
      return 'local_engine_unsupported';
    default:
      return 'local_model_missing';
  }
}

function disabledReason(inputs: KeyboardDirectInputs): KeyboardDirectDisabledReason | null {
  if (!inputs.settingEnabled) return 'setting_off';
  if (inputs.profileNeedsApp) return 'custom_prompt';
  if (isLocal(inputs)) return localDisabledReason(inputs);
  if (!inputs.userId || !inputs.hasSessionCookie) return 'signed_out';
  if (!sendsLikeTheApp(inputs)) return 'not_cloud';
  if (!inputs.cloudTranscriptionAllowed) return 'policy';
  if (inputs.overWordLimit) return 'word_limit';
  return null;
}

/** Pure: the first failing condition, in the spec's order, sets `disabledReason`. */
export function buildKeyboardDirectConfig(inputs: KeyboardDirectInputs): KeyboardDirectConfig {
  // A profile that the keyboard cannot dictate under hands dictation to the app (the keyboard still
  // opens the app as it does for any handed-off take), but it says nothing about the wand: the wand keeps the eligibility the same take has with no profile.
  const baseInputs: KeyboardDirectInputs = {
    ...inputs,
    profileNeedsApp: false,
    cleanupEnabled: inputs.baseCleanupEnabled ?? inputs.cleanupEnabled,
    route: inputs.baseRoute !== undefined ? inputs.baseRoute : inputs.route,
  };
  // An Offline profile dictates in place only while the keyboard can run it: a signed-in account, a
  // Parakeet model the app downloaded, and no custom cleanup prompt the keyboard cannot run. Any
  // other state hands dictation to the app, as `localDisabledReason` says. The wand keeps asking
  // OpenWhispr Cloud either way (the snapshot carries both).
  const wandRunsOnBase =
    inputs.assistant.onCloud && !isLocal(baseInputs) && disabledReason(baseInputs) === null;
  const profileHandsOff =
    inputs.profileNeedsApp === true ||
    (inputs.profileActive === true && disabledReason(inputs) !== null);
  const profileOnly = profileHandsOff && wandRunsOnBase;
  const reason = profileOnly ? null : disabledReason(inputs);
  const enabled = reason === null;
  // Nothing of a dictation the app runs is written: the wand needs the account and its own prompt.
  const dictates = enabled && !profileOnly;
  // A hand-off writes the Cloud engine the wand needs, whatever engine the profile names.
  const local = isLocal(inputs) && !profileOnly;
  const engine = inputs.localEngine;
  const appleCleanup = dictates ? buildAppleCleanupConfig(inputs, local) : null;
  // The keyboard translates through /api/reason only, so a route whose AI runs on the device or
  // with the user's own provider (eligible here with cleanup off) never sends its text there. A
  // Local snapshot never translates either, whatever the cleanup route: the keyboard sends nothing
  // for a Local take (Local Mode with Cloud cleanup included), so a selected target hands the take
  // to the app.
  const translates =
    dictates && !local && inputs.translationApplies && inputs.route?.cleanupMode === 'openwhispr';
  // The assistant rides on the Cloud path's session and audio upload: a Local take never reaches
  // the network, and a provider or on-device assistant route is the app's to run.
  const assists = enabled && wandRunsOnBase;
  const serverCleanupEnabled =
    dictates &&
    !local &&
    inputs.cleanupEnabled &&
    inputs.route?.cleanupMode === 'openwhispr' &&
    !inputs.route.cleanupUnavailable;
  // OpenWhispr Cloud cleanup runs a custom prompt in a request of its own, so the keyboard sends
  // it there; the Apple Intelligence path above keeps the on-device one.
  const customPrompt =
    enabled && serverCleanupEnabled ? (resolveCustomCleanupPrompt(inputs) ?? null) : null;
  return {
    version: 3,
    enabled,
    disabledReason: reason,
    ...(profileOnly ? { dictationHandoff: true as const } : {}),
    engine: local ? 'local' : 'cloud',
    local:
      dictates && local && engine?.engine === 'parakeet'
        ? {
            model: localModelKeyForParakeetVersion(engine.version),
            languageHint: inputs.localLanguageHint,
          }
        : null,
    // Nothing personal sits in the App Group for a path that is off.
    userId: enabled ? inputs.userId : null,
    apiBaseUrl: inputs.apiBaseUrl,
    appVersion: inputs.appVersion,
    language: inputs.language,
    // Server-side cleanup runs only for OpenWhispr Cloud cleanup; Local Mode and Apple
    // Intelligence cleanup leave `/api/transcribe` in raw transcription mode.
    cleanup: {
      enabled: serverCleanupEnabled,
      language: inputs.language,
      toneApplies: local || appleCleanup || customPrompt !== null ? false : inputs.toneApplies,
      customPrompt,
      agentName: customPrompt === null ? null : (inputs.cleanupAgentName ?? null),
    },
    appleCleanup,
    dictionary: dictates ? inputs.dictionary : { personal: [], shared: [], prompt: '' },
    speechPrompt: dictates ? inputs.speechPrompt : '',
    snippets: dictates ? inputs.snippets : [],
    translation: { enabled: translates, prompt: translates ? DEFAULT_TRANSLATE_PROMPT : '' },
    assistant: assists
      ? {
          prompt: composerPromptParts({
            customDictionary: inputs.assistant.dictionary.personal,
            sharedDictionary: inputs.assistant.dictionary.shared,
            language: inputs.assistant.language ?? undefined,
          }),
        }
      : null,
    pauseOtherAudio: dictates && inputs.pauseOtherAudio,
  };
}

export interface KeyboardDirectSyncDeps {
  gather: () => KeyboardDirectInputs;
  subscribe: (listener: () => void) => () => void;
  write: (json: string) => boolean;
  /** Mirrors the pause switch for the app's warm mic, which reads it from the App Group. */
  mirrorPauseOtherAudio: (value: boolean) => boolean;
}

const defaultDeps: KeyboardDirectSyncDeps = {
  gather: gatherKeyboardDirectInputs,
  subscribe: subscribeKeyboardDirectInputs,
  write: (json) => AppGroupStorage.setItem(APP_GROUP_KEYS.KEYBOARD_DIRECT_CONFIG, json),
  mirrorPauseOtherAudio,
};

/**
 * Keeps `keyboard_direct_config` up to date, writing only when the snapshot changes, and mirrors
 * the pause switch the same way.
 */
export function startKeyboardDirectSync(deps: KeyboardDirectSyncDeps = defaultDeps): () => void {
  let written: string | null = null;
  let mirroredPause: boolean | null = null;
  const sync = (): void => {
    const inputs = deps.gather();
    if (
      inputs.pauseOtherAudio !== mirroredPause &&
      deps.mirrorPauseOtherAudio(inputs.pauseOtherAudio)
    ) {
      mirroredPause = inputs.pauseOtherAudio;
    }
    const json = JSON.stringify(buildKeyboardDirectConfig(inputs));
    if (json === written) return;
    if (deps.write(json)) written = json;
  };
  sync();
  return deps.subscribe(sync);
}
