import { AppGroupStorage } from '../index';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
// The keyboard methods of a build that predates the mic time and audio settings.
jest.mock('expo', () => ({
  EventEmitter: class {},
  requireNativeModule: () => ({
    setKeyboardSessionCredential: () => true,
    armWarmMic: () => {},
    getItem: () => null,
  }),
}));

// Intent: a JavaScript update on an older build offers no setting its recorder would ignore.
it('offers no mic settings, and retimes nothing, on a native build without them', () => {
  expect(AppGroupStorage.supportsKeyboardDirectDictation).toBe(true);
  expect(AppGroupStorage.supportsWarmMicSettings).toBe(false);
  expect(() => AppGroupStorage.refreshWarmMicTimer()).not.toThrow();
});
