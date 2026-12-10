jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../../../modules/app-group-storage/src', () => ({ AppGroupStorage: {} }));
jest.mock('../inferenceRouting', () => ({ snapshotTranscriptionJob: jest.fn() }));

import { decodeNativeKeyboardContext, encodeNativeKeyboardContext } from '../nativeKeyboardContext';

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
