import type { TranscriptionJobRoute } from '@/lib/inferenceRouting';
import type { KeyboardTone } from '@/types';
import { decodeKeyboardInferenceRoute } from '@/lib/keyboardInferenceRoute';
import { KEYBOARD_TONES } from '@/lib/keyboardTone';
import { isLocalModelKey, type LocalModelKey } from '@/lib/localModelCatalog';
import { sanitizeResolvedProfile, type ResolvedProfile } from '@/lib/dictationProfiles';

export interface NativeTakeContext {
  version: 1;
  source: 'keyboard' | 'app' | 'upload';
  route: TranscriptionJobRoute;
  tone: KeyboardTone;
  translationTarget: string | null;
  language: string | null;
  localModel: LocalModelKey | null;
  cleanupEnabled: boolean;
  usageIdentity: { userId: string; isAnonymous: boolean } | null;
  usageId?: string;
  cloudFallbackConsent?: boolean;
  // The dictation profile an app or keyboard take runs with; upload takes never carry one.
  profile?: ResolvedProfile;
  // Set when the person's keep-recent-recordings setting was on as an app Home or keyboard take
  // began; the store copies the recording aside when it settles the winner. Uploads never carry it.
  keepAudio?: true;
}

export type NativeKeyboardContext = NativeTakeContext & { source: 'keyboard' };

export function decodeNativeTakeContext(raw: string): NativeTakeContext {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const route = value.route;
    const identity = value.usageIdentity;
    if (
      value.version !== 1 ||
      (value.source !== 'keyboard' && value.source !== 'app' && value.source !== 'upload') ||
      (value.source !== 'keyboard' &&
        (value.tone !== 'default' || value.translationTarget !== null)) ||
      (value.cloudFallbackConsent !== undefined &&
        (value.cloudFallbackConsent !== true ||
          (value.source !== 'app' && value.source !== 'upload') ||
          (route as Record<string, unknown> | null)?.provider !== 'cloud')) ||
      !route ||
      typeof route !== 'object' ||
      Array.isArray(route) ||
      typeof value.tone !== 'string' ||
      !KEYBOARD_TONES.some((tone) => tone.value === value.tone) ||
      (value.translationTarget !== null && typeof value.translationTarget !== 'string') ||
      (value.language !== null && typeof value.language !== 'string') ||
      (value.localModel !== null &&
        (typeof value.localModel !== 'string' || !isLocalModelKey(value.localModel))) ||
      typeof value.cleanupEnabled !== 'boolean' ||
      (value.profile !== undefined &&
        (value.source === 'upload' || sanitizeResolvedProfile(value.profile) === undefined)) ||
      (value.keepAudio !== undefined && (value.keepAudio !== true || value.source === 'upload')) ||
      (value.usageId !== undefined &&
        (typeof value.usageId !== 'string' || !value.usageId || value.usageId.length > 128)) ||
      (identity !== null &&
        (!identity ||
          typeof identity !== 'object' ||
          Array.isArray(identity) ||
          typeof (identity as Record<string, unknown>).userId !== 'string' ||
          typeof (identity as Record<string, unknown>).isAnonymous !== 'boolean'))
    )
      throw new Error('Invalid context');
    const owner = identity as { userId: string; isAnonymous: boolean } | null;
    return {
      version: 1,
      source: value.source as 'keyboard' | 'app' | 'upload',
      route: decodeKeyboardInferenceRoute(route as Record<string, unknown>),
      tone: value.tone as KeyboardTone,
      translationTarget: value.translationTarget as string | null,
      language: value.language as string | null,
      localModel: value.localModel as LocalModelKey | null,
      cleanupEnabled: value.cleanupEnabled,
      usageIdentity: owner && { userId: owner.userId, isAnonymous: owner.isAnonymous },
      ...(typeof value.usageId === 'string' ? { usageId: value.usageId } : {}),
      ...(value.cloudFallbackConsent === true ? { cloudFallbackConsent: true } : {}),
      ...(value.keepAudio === true ? { keepAudio: true as const } : {}),
      ...(value.profile !== undefined
        ? { profile: sanitizeResolvedProfile(value.profile) as ResolvedProfile }
        : {}),
    };
  } catch {
    throw new Error('The original recording settings are unavailable.');
  }
}

export function decodeNativeKeyboardContext(raw: string): NativeKeyboardContext {
  try {
    const value = decodeNativeTakeContext(raw);
    if (value.source !== 'keyboard') throw new Error('Invalid source');
    return value as NativeKeyboardContext;
  } catch {
    throw new Error('The original keyboard recording settings are unavailable.');
  }
}

export function encodeNativeAppContext(
  input: Omit<NativeTakeContext, 'version' | 'source' | 'tone' | 'translationTarget'>,
): string {
  return JSON.stringify({
    ...input,
    usageIdentity: input.usageIdentity && {
      userId: input.usageIdentity.userId,
      isAnonymous: input.usageIdentity.isAnonymous,
    },
    version: 1,
    source: 'app',
    tone: 'default',
    translationTarget: null,
  } satisfies NativeTakeContext);
}

export function encodeNativeUploadContext(
  input: Omit<NativeTakeContext, 'version' | 'source' | 'tone' | 'translationTarget'>,
): string {
  return JSON.stringify({
    ...input,
    usageIdentity: input.usageIdentity && {
      userId: input.usageIdentity.userId,
      isAnonymous: input.usageIdentity.isAnonymous,
    },
    version: 1,
    source: 'upload',
    tone: 'default',
    translationTarget: null,
  } satisfies NativeTakeContext);
}

export function encodeNativeKeyboardContext(
  input: Omit<NativeKeyboardContext, 'version' | 'source'>,
): string {
  return JSON.stringify({
    version: 1,
    source: 'keyboard',
    route: input.route,
    tone: input.tone,
    translationTarget: input.translationTarget,
    language: input.language,
    localModel: input.localModel,
    cleanupEnabled: input.cleanupEnabled,
    usageIdentity: input.usageIdentity && {
      userId: input.usageIdentity.userId,
      isAnonymous: input.usageIdentity.isAnonymous,
    },
    ...(input.usageId === undefined ? {} : { usageId: input.usageId }),
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.keepAudio ? { keepAudio: true } : {}),
  } satisfies NativeKeyboardContext);
}
