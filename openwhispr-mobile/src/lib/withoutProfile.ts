import type { NativeTakeContext } from '@/lib/nativeKeyboardContext';

/** The context without its profile: a consented Cloud retry carries the Cloud route alone. */
export function withoutProfile(context: NativeTakeContext): NativeTakeContext {
  const { profile: _profile, ...rest } = context;
  return rest;
}
