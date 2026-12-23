jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../../modules/app-group-storage/src', () => ({ AppGroupStorage: {} }));
jest.mock('../inferenceRouting', () => ({ snapshotTranscriptionJob: jest.fn() }));

import {
  decodeNativeKeyboardContext,
  encodeNativeKeyboardContext,
  decodeNativeTakeContext,
  encodeNativeAppContext,
  encodeNativeUploadContext,
} from '../nativeKeyboardContext';

it('keeps a migrated usage id and rejects an empty id', () => {
  const encoded = encodeNativeAppContext({
    route: { provider: 'cloud' },
    language: 'en',
    localModel: null,
    cleanupEnabled: false,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
    usageId: 'usage-42',
  });
  expect(decodeNativeTakeContext(encoded).usageId).toBe('usage-42');
  expect(() =>
    decodeNativeTakeContext(JSON.stringify({ ...JSON.parse(encoded), usageId: '' })),
  ).toThrow();
});

it('captures an app recording route and account without a session cookie', () => {
  const encoded = encodeNativeAppContext({
    route: { provider: 'cloud', cleanupRoute: { mode: 'local', scope: 'cleanup' } },
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false, cookie: 'session=private' } as {
      userId: string;
      isAnonymous: boolean;
    },
  });
  expect(decodeNativeTakeContext(encoded)).toMatchObject({
    source: 'app',
    tone: 'default',
    translationTarget: null,
    language: 'en',
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  expect(encoded).not.toContain('session=private');
  expect(() => decodeNativeKeyboardContext(encoded)).toThrow();
  const invalid = { ...JSON.parse(encoded), translationTarget: 'es' };
  expect(() => decodeNativeTakeContext(JSON.stringify(invalid))).toThrow();
});

it('captures file upload settings and the account without a session cookie', () => {
  const encoded = encodeNativeUploadContext({
    route: { provider: 'cloud', cleanupRoute: { mode: 'local', scope: 'cleanup' } },
    language: 'es',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false, cookie: 'session=private' } as {
      userId: string;
      isAnonymous: boolean;
    },
  });
  expect(decodeNativeTakeContext(encoded)).toMatchObject({
    source: 'upload',
    language: 'es',
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  expect(encoded).not.toContain('session=private');
  expect(() => decodeNativeKeyboardContext(encoded)).toThrow();
  expect(() =>
    decodeNativeTakeContext(JSON.stringify({ ...JSON.parse(encoded), translationTarget: 'es' })),
  ).toThrow();
});

it('captures the keyboard take settings and usage identity without its session cookie', () => {
  const usage = { userId: 'user-42', isAnonymous: false, cookie: 'session=private' };
  const encoded = encodeNativeKeyboardContext({
    route: {
      provider: 'byok',
      inferenceRoute: {
        mode: 'providers',
        scope: 'dictation',
        providerId: 'groq',
        modelId: 'whisper-large-v3-turbo',
        endpoint: 'https://api.groq.com/openai/v1',
        credentialRef: 'provider.groq',
      },
      cleanupRoute: { mode: 'local', scope: 'cleanup' },
    },
    tone: 'formal',
    translationTarget: 'es',
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: usage,
  });
  expect(JSON.parse(encoded)).toEqual({
    version: 1,
    source: 'keyboard',
    route: {
      provider: 'byok',
      inferenceRoute: {
        mode: 'providers',
        scope: 'dictation',
        providerId: 'groq',
        modelId: 'whisper-large-v3-turbo',
        endpoint: 'https://api.groq.com/openai/v1',
        credentialRef: 'provider.groq',
      },
      cleanupRoute: { mode: 'local', scope: 'cleanup' },
    },
    tone: 'formal',
    translationTarget: 'es',
    language: 'en',
    localModel: null,
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  expect(encoded).not.toContain('session=private');
  expect(decodeNativeKeyboardContext(encoded)).toMatchObject({
    route: {
      provider: 'byok',
      inferenceRoute: { providerId: 'groq', modelId: 'whisper-large-v3-turbo' },
    },
    tone: 'formal',
    translationTarget: 'es',
    language: 'en',
    cleanupEnabled: true,
    usageIdentity: { userId: 'user-42', isAnonymous: false },
  });
  const damaged = { ...JSON.parse(encoded), route: { provider: 'byok' } };
  expect(() => decodeNativeKeyboardContext(JSON.stringify(damaged))).toThrow(
    'The original keyboard recording settings are unavailable.',
  );
});

it('carries the dictation profile on a keyboard take and refuses one on an upload', () => {
  const profile = {
    profileId: 'offline',
    dictation: { mode: 'local' as const },
    cleanupOptions: { prompt: 'Clean ${output}' },
  };
  const encoded = encodeNativeKeyboardContext({
    route: { provider: 'local' },
    tone: 'default',
    translationTarget: null,
    language: null,
    localModel: 'parakeet-v3',
    cleanupEnabled: true,
    usageIdentity: null,
    profile,
  });
  expect(decodeNativeKeyboardContext(encoded).profile).toMatchObject({ profileId: 'offline' });
  expect(() =>
    decodeNativeTakeContext(JSON.stringify({ ...JSON.parse(encoded), source: 'upload' })),
  ).toThrow();
});
