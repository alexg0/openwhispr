import prompts from '@/config/prompts/dictationProfilePrompts.json';
import type { InferenceSelection } from '@/lib/mobileProviders';
import { isLocalModelKey, type LocalModelKey } from '@/lib/localModelCatalog';

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high';
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
];

export const ONLINE_CLEANUP_PROMPT: string = prompts.onlineCleanupPrompt;
export const OFFLINE_CLEANUP_PROMPT: string = prompts.offlineCleanupPrompt;
export const OUTPUT_PLACEHOLDER = '${output}';
export const TONE_PLACEHOLDER = '${tone}';

/** `settings` follows today's AI Models choice for the stage, which is what Custom means. */
export type SpeechChoice =
  | { kind: 'settings' }
  | { kind: 'provider'; providerId: string; modelId: string }
  | { kind: 'local'; modelId: LocalModelKey };

export type TextChoice =
  | { kind: 'settings' }
  | { kind: 'provider'; providerId: string; modelId: string }
  | { kind: 'apple' }
  | { kind: 'none' };

export interface StageOptions {
  prompt?: string;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  /** A JSON object text merged into the request body; see validateCustomJson. */
  customJson?: string;
}

export interface DictationProfile {
  id: string;
  name: string;
  builtIn: boolean;
  speech: SpeechChoice;
  speechOptions?: Pick<StageOptions, 'customJson'>;
  text: TextChoice;
  cleanup: StageOptions;
  /** Automatic: each stage that fails online is redone with the Offline profile. */
  fallbackTo?: 'offline';
}

export const CUSTOM_PROFILE_ID = 'custom';

const ONLINE_SPEECH: SpeechChoice = {
  kind: 'provider',
  providerId: 'openai',
  modelId: 'gpt-transcribe',
};
const LUNA_TEXT: TextChoice = { kind: 'provider', providerId: 'openai', modelId: 'gpt-6-luna' };
const PARAKEET_V3: SpeechChoice = { kind: 'local', modelId: 'parakeet-v3' };

export const DEFAULT_DICTATION_PROFILES: readonly DictationProfile[] = [
  {
    id: 'online',
    name: 'Online',
    builtIn: true,
    speech: ONLINE_SPEECH,
    text: LUNA_TEXT,
    cleanup: { prompt: ONLINE_CLEANUP_PROMPT, reasoningEffort: 'none' },
  },
  {
    id: 'offline',
    name: 'Offline',
    builtIn: true,
    speech: PARAKEET_V3,
    text: { kind: 'apple' },
    cleanup: { prompt: OFFLINE_CLEANUP_PROMPT },
  },
  {
    id: 'hybrid',
    name: 'Hybrid',
    builtIn: true,
    speech: PARAKEET_V3,
    text: LUNA_TEXT,
    cleanup: { prompt: ONLINE_CLEANUP_PROMPT, reasoningEffort: 'none' },
  },
  {
    id: 'automatic',
    name: 'Automatic',
    builtIn: true,
    speech: ONLINE_SPEECH,
    text: LUNA_TEXT,
    cleanup: { prompt: ONLINE_CLEANUP_PROMPT, reasoningEffort: 'none' },
    fallbackTo: 'offline',
  },
  {
    id: CUSTOM_PROFILE_ID,
    name: 'Custom',
    builtIn: true,
    speech: { kind: 'settings' },
    text: { kind: 'settings' },
    cleanup: {},
  },
];

/** A cleanup prompt the user did not write: unset, or the built-in Offline prompt. */
export function isDefaultProfileCleanupPrompt(prompt: string | undefined): boolean {
  return !prompt?.trim() || prompt === OFFLINE_CLEANUP_PROMPT;
}

export const OFFLINE_PROFILE_ID = 'offline';

/**
 * Automatic stays out of every list until its retries follow the approved per-kind counts without
 * resending an upload whose outcome is unknown; a saved Automatic selection resolves to no profile.
 */
export const WITHHELD_PROFILE_IDS: readonly string[] = ['automatic'];

/**
 * Offline's promise is that nothing reaches a server, so an edit cannot leave this device's models:
 * speech stays local, text stays Apple or off, and no fallback, custom body or JSON can be added.
 */
export function pinOfflineProfile(profile: DictationProfile): DictationProfile {
  if (profile.id !== OFFLINE_PROFILE_ID) return profile;
  const fallback = DEFAULT_DICTATION_PROFILES.find(
    (candidate) => candidate.id === OFFLINE_PROFILE_ID,
  )!;
  const { customJson: _ignored, ...cleanup } = profile.cleanup ?? {};
  const pinned: DictationProfile = {
    id: OFFLINE_PROFILE_ID,
    name: profile.name,
    builtIn: true,
    speech:
      profile.speech?.kind === 'local' && isLocalModelKey(profile.speech.modelId)
        ? profile.speech
        : fallback.speech,
    text: profile.text?.kind === 'none' ? profile.text : { kind: 'apple' },
    cleanup,
  };
  return pinned;
}

export interface StoredDictationProfiles {
  activeId: string;
  /** Edited or added profiles, by id; a built-in id here replaces its default. */
  profiles: DictationProfile[];
}

export function listDictationProfiles(
  stored: StoredDictationProfiles | undefined,
): DictationProfile[] {
  // An edit never adds a fallback to a built-in, and an added entry that names one is Automatic
  // under another name, which stays withheld.
  const edited = new Map(
    (stored?.profiles ?? []).map((profile) => {
      const { fallbackTo: _dropped, ...rest } = profile;
      return [profile.id, pinOfflineProfile(rest)] as const;
    }),
  );
  const defaults = DEFAULT_DICTATION_PROFILES.filter(
    (profile) => !WITHHELD_PROFILE_IDS.includes(profile.id),
  ).map((profile) => edited.get(profile.id) ?? profile);
  const added = (stored?.profiles ?? []).filter(
    (profile) =>
      !profile.fallbackTo &&
      !DEFAULT_DICTATION_PROFILES.some((candidate) => candidate.id === profile.id),
  );
  return [...defaults, ...added];
}

export function getActiveDictationProfile(
  stored: StoredDictationProfiles | undefined,
): DictationProfile | undefined {
  if (!stored) return undefined;
  return listDictationProfiles(stored).find((profile) => profile.id === stored.activeId);
}

/** A saved profile by id. */
export function findDictationProfile(
  stored: StoredDictationProfiles | undefined,
  id: string,
): DictationProfile | undefined {
  return listDictationProfiles(stored).find((profile) => profile.id === id);
}

/** Body fields the app owns: custom JSON must never replace the model, the text or the audio. */
const RESERVED_CUSTOM_KEYS: readonly string[] = [
  'model',
  'messages',
  'input',
  'file',
  'stream',
  'system',
] as const;

// The speech request writes these itself (the language setting and the dictionary hint), so a
// profile value would be overwritten or would overwrite them without a word.
const SPEECH_OWNED_KEYS: readonly string[] = [
  'language',
  'languages',
  'prompt',
  'keywords',
] as const;

/** `languages[]` is the array spelling the multipart request writes for the same app-owned field. */
export function isSpeechOwnedKey(key: string): boolean {
  return SPEECH_OWNED_KEYS.includes(key.toLowerCase().replace(/\[\]$/, ''));
}

/**
 * The fields a cleanup request writes itself, so a saved custom JSON can neither set nor compete
 * with them: the editor refuses them at Save and the adapters drop them from stored values.
 * `temperature` is owned both when the model takes none (its catalog entry decides) and when the
 * profile sets its own.
 */
export function cleanupOwnedKeys(request: {
  anthropic: boolean;
  thinkingSwitch: boolean;
  reasoningEffort: boolean;
  takesTemperature: boolean;
  ownTemperature: boolean;
}): string[] {
  const temperature = !request.takesTemperature || request.ownTemperature ? ['temperature'] : [];
  if (request.anthropic) {
    // The Messages API takes `output_config.effort`; a top-level `reasoning_effort` is another adapter's field.
    return [
      'max_tokens',
      'reasoning_effort',
      ...(request.thinkingSwitch ? ['thinking'] : []),
      ...temperature,
    ];
  }
  return [...(request.reasoningEffort ? ['reasoning_effort'] : []), ...temperature];
}

export type CustomJsonResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: 'not_json' | 'not_object' | 'reserved_key'; key?: string };

/** The result never echoes the text: a custom body can hold secrets and is never logged. */
export function validateCustomJson(text: string | undefined): CustomJsonResult {
  if (text === undefined || text.trim() === '') return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_object' };
  }
  const record = parsed as Record<string, unknown>;
  const key = Object.keys(record).find((candidate) =>
    RESERVED_CUSTOM_KEYS.includes(candidate.toLowerCase()),
  );
  return key ? { ok: false, reason: 'reserved_key', key } : { ok: true, value: record };
}

/**
 * Speech request fields travel as form fields, so only plain values reach the provider; an object,
 * array or null would be dropped without a word.
 */
export function speechJsonProblem(text: string | undefined): string | undefined {
  const parsed = validateCustomJson(text);
  if (!parsed.ok) return undefined;
  const owned = Object.keys(parsed.value).find(isSpeechOwnedKey);
  if (owned) return `"${owned}" is set by the app for every request and can not be changed here.`;
  const bad = Object.entries(parsed.value).find(
    ([, value]) => !['string', 'number', 'boolean'].includes(typeof value),
  );
  return bad ? `"${bad[0]}" must be a text, number or true/false value.` : undefined;
}

/** Renders placeholders from the template without interpreting placeholder text in the transcript. */
export function renderCleanupPrompt(template: string, transcript: string, tone = ''): string {
  const hasTone = template.includes(TONE_PLACEHOLDER);
  const rendered = template.replace(/\$\{(output|tone)\}/g, (_match, key: string) =>
    key === 'output' ? transcript : tone,
  );
  return !hasTone && tone ? `${rendered}\n\n${tone}` : rendered;
}

// A profile names a provider, never a key: the key is the one saved for that provider in AI Models.
function providerSelection(providerId: string, modelId: string): InferenceSelection {
  return { mode: 'providers', providerId, modelId, credentialRef: `provider.${providerId}` };
}

export function speechSelection(choice: SpeechChoice): InferenceSelection | undefined {
  if (choice.kind === 'provider') {
    return providerSelection(choice.providerId, choice.modelId);
  }
  if (choice.kind === 'local') return { mode: 'local', modelId: choice.modelId };
  return undefined;
}

/** `none` is cleanup off; `undefined` keeps today's selection. */
export function textSelection(choice: TextChoice): InferenceSelection | undefined {
  if (choice.kind === 'provider') {
    return providerSelection(choice.providerId, choice.modelId);
  }
  if (choice.kind === 'apple') return { mode: 'local', modelId: 'apple-fm' };
  return undefined;
}

/** What one dictation runs with, taken once at record start like the rest of the job's route. */
export interface ResolvedProfile {
  profileId: string;
  dictation?: InferenceSelection;
  cleanup?: InferenceSelection;
  cleanupEnabled?: false;
  localModel?: LocalModelKey;
  cleanupOptions: StageOptions;
  speechOptions?: Pick<StageOptions, 'customJson'>;
  /** The Offline stages the job falls back to, per stage, when the profile asks for it. */
  fallback?: ResolvedProfile;
}

/**
 * A profile whose own cleanup stage is on-device with the default prompt. Default cleanup types the
 * recognizer's text, whatever the profile's speech stage or the AI Models cleanup pick.
 */
export function isRawDefaultCleanupProfile(resolved: ResolvedProfile | undefined): boolean {
  return (
    resolved?.cleanup?.mode === 'local' &&
    resolved.cleanupEnabled !== false &&
    isDefaultProfileCleanupPrompt(resolved.cleanupOptions.prompt)
  );
}

/** Offline sends nothing to any server: both stages run on this iPhone, or cleanup is off. */
export function isOfflineProfile(resolved: ResolvedProfile | undefined): boolean {
  if (!resolved || resolved.fallback) return false;
  const speechLocal = resolved.dictation?.mode === 'local';
  const cleanupLocal = resolved.cleanupEnabled === false || resolved.cleanup?.mode === 'local';
  return speechLocal && cleanupLocal;
}

export function resolveDictationProfile(
  profile: DictationProfile,
  lookup: (id: string) => DictationProfile | undefined = (id) =>
    DEFAULT_DICTATION_PROFILES.find((candidate) => candidate.id === id),
): ResolvedProfile {
  profile = pinOfflineProfile(profile);
  const offline = profile.fallbackTo ? lookup(profile.fallbackTo) : undefined;
  return {
    profileId: profile.id,
    dictation: speechSelection(profile.speech),
    cleanup: textSelection(profile.text),
    ...(profile.text.kind === 'none' ? { cleanupEnabled: false as const } : {}),
    ...(profile.speech.kind === 'local' ? { localModel: profile.speech.modelId } : {}),
    cleanupOptions: profile.cleanup,
    speechOptions: profile.speechOptions,
    ...(offline ? { fallback: resolveDictationProfile(offline, lookup) } : {}),
  };
}

function selectionOrUndefined(value: unknown): InferenceSelection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  if (fields.mode !== 'providers' && fields.mode !== 'local') return undefined;
  const selection: InferenceSelection = { mode: fields.mode };
  for (const key of ['providerId', 'modelId'] as const) {
    if (fields[key] === undefined) continue;
    if (typeof fields[key] !== 'string') return undefined;
    selection[key] = fields[key] as string;
  }
  if (selection.mode === 'providers') {
    if (!selection.providerId || !/^[a-z][a-z0-9-]*$/.test(selection.providerId)) return undefined;
    if (selection.providerId === 'custom') return undefined;
    selection.credentialRef = `provider.${selection.providerId}`;
  }
  return selection;
}

function stageOptionsOrUndefined(value: unknown): StageOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  const options: StageOptions = {};
  if (fields.prompt !== undefined) {
    if (typeof fields.prompt !== 'string') return undefined;
    options.prompt = fields.prompt;
  }
  if (fields.reasoningEffort !== undefined) {
    if (!REASONING_EFFORTS.includes(fields.reasoningEffort as ReasoningEffort)) return undefined;
    options.reasoningEffort = fields.reasoningEffort as ReasoningEffort;
  }
  if (fields.temperature !== undefined) {
    if (typeof fields.temperature !== 'number' || !Number.isFinite(fields.temperature)) {
      return undefined;
    }
    options.temperature = fields.temperature;
  }
  if (fields.customJson !== undefined) {
    if (
      typeof fields.customJson !== 'string' ||
      validateCustomJson(fields.customJson).ok === false
    ) {
      return undefined;
    }
    options.customJson = fields.customJson;
  }
  return options;
}

/**
 * Reads a profile back from a take's saved context. Anything that is not exactly a resolved
 * profile is refused, so a damaged context never sends audio or text somewhere it did not name.
 */
export function sanitizeResolvedProfile(value: unknown, depth = 0): ResolvedProfile | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 1) return undefined;
  const fields = value as Record<string, unknown>;
  if (typeof fields.profileId !== 'string' || !fields.profileId) return undefined;
  const cleanupOptions = stageOptionsOrUndefined(fields.cleanupOptions);
  if (!cleanupOptions) return undefined;
  const resolved: ResolvedProfile = { profileId: fields.profileId, cleanupOptions };
  if (fields.dictation !== undefined) {
    resolved.dictation = selectionOrUndefined(fields.dictation);
    if (!resolved.dictation) return undefined;
  }
  if (fields.cleanup !== undefined) {
    resolved.cleanup = selectionOrUndefined(fields.cleanup);
    if (!resolved.cleanup) return undefined;
  }
  if (fields.cleanupEnabled !== undefined) {
    if (fields.cleanupEnabled !== false) return undefined;
    resolved.cleanupEnabled = false;
  }
  if (fields.localModel !== undefined) {
    if (typeof fields.localModel !== 'string' || !isLocalModelKey(fields.localModel)) {
      return undefined;
    }
    resolved.localModel = fields.localModel;
  }
  if (fields.speechOptions !== undefined) {
    const speech = stageOptionsOrUndefined(fields.speechOptions);
    if (!speech) return undefined;
    resolved.speechOptions = { customJson: speech.customJson };
  }
  // Only Automatic carries a fallback, and it is withheld, so a saved take cannot start it.
  if (fields.fallback !== undefined) return undefined;
  return resolved;
}
