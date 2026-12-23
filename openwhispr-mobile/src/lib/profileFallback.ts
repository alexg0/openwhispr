export type FailureKind = 'offline' | 'timeout' | 'server' | 'rate_limited' | 'auth' | 'other';

function field(error: unknown, key: 'code' | 'status' | 'name' | 'message'): unknown {
  return typeof error === 'object' && error !== null && key in error
    ? (error as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Sorts a failed online stage for Automatic. Only the first five may fall back; a request the
 * provider refused as malformed or a reply the app rejected would fail the same way again.
 */
export function classifyFailure(error: unknown): FailureKind {
  const code = field(error, 'code');
  const status = field(error, 'status');
  // A cold start with no network can't read the workspace policy; Offline is never remote.
  if (
    code === 'PROVIDER_NETWORK_ERROR' ||
    code === 'PROVIDER_UNDELIVERED' ||
    code === 'PROVIDER_LOCAL_NETWORK_ERROR' ||
    code === 'POLICY_UNRESOLVED'
  ) {
    return 'offline';
  }
  if (field(error, 'name') === 'AbortError' || code === 'PROVIDER_TIMED_OUT') return 'timeout';
  if (code === 'INVALID_CREDENTIAL' || status === 401 || status === 403) return 'auth';
  if (code === 'PROVIDER_RATE_LIMITED' || status === 429) return 'rate_limited';
  if (typeof status === 'number' && status >= 500) return 'server';
  // React Native's fetch rejects with a bare TypeError when there is no connection.
  if (error instanceof TypeError && /network request failed|failed to fetch/i.test(error.message)) {
    return 'offline';
  }
  return 'other';
}

export function canFallBack(kind: FailureKind): boolean {
  return kind !== 'other';
}

/** No network means a retry cannot succeed, so Automatic moves to Offline at once. */
export function retriesBeforeFallback(kind: FailureKind): 0 | 1 {
  return kind === 'offline' ? 0 : 1;
}

export function fallbackReason(kind: FailureKind): string {
  switch (kind) {
    case 'offline':
      return 'no network';
    case 'timeout':
      return 'the online model timed out';
    case 'server':
      return 'the online model was unavailable';
    case 'rate_limited':
      return 'the online model was rate limited';
    case 'auth':
      return 'the online key was refused';
    default:
      return 'the online model failed';
  }
}
