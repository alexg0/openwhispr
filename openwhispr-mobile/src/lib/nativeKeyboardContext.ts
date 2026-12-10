import type { TranscriptionJobRoute } from '@/lib/inferenceRouting';
import type { KeyboardTone } from '@/types';
import { decodeKeyboardInferenceRoute } from '@/lib/keyboardInferenceRoute';
import { KEYBOARD_TONES } from '@/lib/keyboardTone';
import { isLocalModelKey, type LocalModelKey } from '@/lib/localModelCatalog';

export interface NativeKeyboardContext {
  version: 1;
  source: 'keyboard';
  route: TranscriptionJobRoute;
  tone: KeyboardTone;
  translationTarget: string | null;
  language: string | null;
  localModel: LocalModelKey | null;
  cleanupEnabled: boolean;
  usageIdentity: { userId: string; isAnonymous: boolean } | null;
}

export function decodeNativeKeyboardContext(raw: string): NativeKeyboardContext {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const route = value.route;
    const identity = value.usageIdentity;
    if (
      value.version !== 1 ||
      value.source !== 'keyboard' ||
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
      source: 'keyboard',
      route: decodeKeyboardInferenceRoute(route as Record<string, unknown>),
      tone: value.tone as KeyboardTone,
      translationTarget: value.translationTarget as string | null,
      language: value.language as string | null,
      localModel: value.localModel as LocalModelKey | null,
      cleanupEnabled: value.cleanupEnabled,
      usageIdentity: owner && { userId: owner.userId, isAnonymous: owner.isAnonymous },
    };
  } catch {
    throw new Error('The original keyboard recording settings are unavailable.');
  }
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
  } satisfies NativeKeyboardContext);
}
