/** Automatic's rule for which online failures Offline answers, and which wait for no retry. */
import { canFallBack, classifyFailure, retriesBeforeFallback } from '@/lib/profileFallback';

const coded = (code: string, status?: number): Error =>
  Object.assign(new Error('x'), { code, status });

describe('classifyFailure', () => {
  it.each([
    ['PROVIDER_NETWORK_ERROR', coded('PROVIDER_NETWORK_ERROR'), 'offline'],
    ['a cold policy lookup with no network', coded('POLICY_UNRESOLVED'), 'offline'],
    ['a bare fetch rejection', new TypeError('Network request failed'), 'offline'],
    ['an abort', Object.assign(new Error('x'), { name: 'AbortError' }), 'timeout'],
    ['PROVIDER_TIMED_OUT', coded('PROVIDER_TIMED_OUT'), 'timeout'],
    ['a 503', coded('PROVIDER_UNAVAILABLE', 503), 'server'],
    ['a 429', coded('PROVIDER_RATE_LIMITED', 429), 'rate_limited'],
    ['a refused key', coded('INVALID_CREDENTIAL', 401), 'auth'],
    ['a 400', coded('PROVIDER_REQUEST_REFUSED', 400), 'other'],
    ['an unknown error', new Error('boom'), 'other'],
  ])('reads %s', (_name, error, kind) => {
    expect(classifyFailure(error)).toBe(kind);
  });

  it('falls back on every kind but other, and retries only when the network was reachable', () => {
    expect(canFallBack('other')).toBe(false);
    expect(canFallBack('offline')).toBe(true);
    expect(retriesBeforeFallback('offline')).toBe(0);
    expect(retriesBeforeFallback('server')).toBe(1);
  });
});
