import { AppGroupStorage } from '../index';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => ({
  EventEmitter: class {},
  requireNativeModule: () => ({ getItem: () => 'legacy value' }),
}));

it('refuses guarded work when an older native build has no take authority', () => {
  expect(() => AppGroupStorage.takeAuthority.create('keyboard-take-42')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.registerRetry('keyboard-take-42')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.cancel('keyboard-take-42')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.createWithContext('keyboard-take-42', '{}')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.listLive()).toThrow('Take authority is unavailable.');
  expect(() => AppGroupStorage.takeAuthority.readContext('keyboard-take-42')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() =>
    AppGroupStorage.takeAuthority.acknowledgeHistory('keyboard-take-42', 'version-1'),
  ).toThrow('Take authority is unavailable.');
  expect(() => AppGroupStorage.takeAuthority.bindProvider('keyboard-take-42', 1, 'byok')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.bindContext('keyboard-take-42', '{}')).toThrow(
    'Take authority is unavailable.',
  );
  expect(() => AppGroupStorage.takeAuthority.listBlocked()).toThrow(
    'Take authority is unavailable.',
  );
  expect(() =>
    AppGroupStorage.takeAuthority.replaceManifestAfterFallback(
      'keyboard-take-42',
      1,
      'transfer-1',
      ['whole'],
    ),
  ).toThrow('Take authority is unavailable.');
});

it('leaves the original keyboard handoff usable on native builds predating direct dictation', () => {
  expect(AppGroupStorage.supportsKeyboardDirectDictation).toBe(false);
  expect(AppGroupStorage.supportsKeyboardDirectPauseAudio).toBe(false);
  expect(AppGroupStorage.supportsKeyboardAppleCleanup).toBe(false);
  expect(AppGroupStorage.supportsKeyboardDirectOpenAI).toBe(false);
  expect(AppGroupStorage.setKeyboardSessionCredential(null)).toBe(false);
  expect(AppGroupStorage.setKeyboardOpenAICredential(null)).toBe(false);
  expect(AppGroupStorage.getAppGroupContainerPath()).toBeNull();
  expect(AppGroupStorage.wrapPcmAsWav('capture.pcm', 'capture.wav')).toBe(false);
  expect(AppGroupStorage.getItem('legacy')).toBe('legacy value');
});
