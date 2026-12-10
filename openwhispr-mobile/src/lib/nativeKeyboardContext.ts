import type { TranscriptionJobRoute } from '@/lib/inferenceRouting';
import type { KeyboardTone } from '@/types';

export interface NativeKeyboardContext {
  version: 1;
  source: 'keyboard';
  route: TranscriptionJobRoute;
  tone: KeyboardTone;
  translationTarget: string | null;
  language: string | null;
  localModel: string | null;
  cleanupEnabled: boolean;
  usageIdentity: { userId: string; isAnonymous: boolean } | null;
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
