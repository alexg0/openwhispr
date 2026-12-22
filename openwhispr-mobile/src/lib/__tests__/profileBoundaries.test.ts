import {
  DEFAULT_DICTATION_PROFILES,
  isOfflineProfile,
  resolveDictationProfile,
} from '@/lib/dictationProfiles';
import { buildKeyboardDirectConfig, type KeyboardDirectInputs } from '@/lib/keyboardDirectSync';
import { decodeNativeTakeContext } from '@/lib/nativeKeyboardContext';

// Release boundary: the Offline profile reaches no server from either keyboard path, and the
// withheld Automatic profile cannot be started from a saved take.
jest.mock('@/lib/keyboardDirectInputs', () => ({ gatherKeyboardDirectInputs: jest.fn() }));
jest.mock('react-native', () => ({
  Platform: require('./reactNativePlatformMock').mockIosPlatform,
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { setItem: jest.fn(() => true) },
  APP_GROUP_KEYS: { KEYBOARD_DIRECT_CONFIG: 'keyboard_direct_config' },
}));
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('../inferenceRouting', () => ({ snapshotTranscriptionJob: jest.fn() }));

const byId = (id: string) => DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === id)!;

function offlineInputs(overrides: Partial<KeyboardDirectInputs> = {}): KeyboardDirectInputs {
  return {
    settingEnabled: true,
    pauseOtherAudio: false,
    userId: 'u1',
    hasSessionCookie: true,
    route: { provider: 'local', cleanupMode: 'local', cleanupUnavailable: false },
    cleanupEnabled: true,
    customCleanupPrompt: false,
    cloudTranscriptionAllowed: true,
    overWordLimit: false,
    apiBaseUrl: 'https://api.openwhispr.com',
    appVersion: '1.2.6',
    language: 'en',
    toneApplies: false,
    dictionary: { personal: ['Kubernetes'], shared: [], prompt: 'Kubernetes' },
    speechPrompt: 'notes',
    snippets: [],
    localEngine: { engine: 'parakeet', version: 'v3' },
    localLanguageHint: null,
    translationApplies: false,
    assistant: { onCloud: false, dictionary: { personal: [], shared: [] }, language: null },
    ...overrides,
  } as KeyboardDirectInputs;
}

describe('the Offline profile on the keyboard', () => {
  it('is an offline job and leaves the direct path with a local route', () => {
    expect(isOfflineProfile(resolveDictationProfile(byId('offline')))).toBe(true);
  });

  it('hands the take to the app, and the direct config carries no account, text or route to a server', () => {
    const config = buildKeyboardDirectConfig(offlineInputs({ profileNeedsApp: true }));

    expect(config.enabled).toBe(false);
    expect(config.disabledReason).toBe('custom_prompt');
    expect(config.userId).toBeNull();
    expect(config.cleanup.enabled).toBe(false);
    expect(config.translation.enabled).toBe(false);
    expect(config.assistant).toBeNull();
    expect(config.dictionary).toEqual({ personal: [], shared: [], prompt: '' });
    expect(config.speechPrompt).toBe('');
  });

  it('runs on this phone with server cleanup and the assistant off when the direct path stays on', () => {
    const config = buildKeyboardDirectConfig(offlineInputs());

    expect(config.enabled).toBe(true);
    expect(config.engine).toBe('local');
    expect(config.cleanup.enabled).toBe(false);
    expect(config.translation.enabled).toBe(false);
    expect(config.assistant).toBeNull();
  });
});

describe('the withheld Automatic profile', () => {
  it('cannot be started from a saved take, since it carries a fallback', () => {
    const profile = resolveDictationProfile(byId('automatic'));
    expect(profile.fallback).toBeDefined();
    const context = JSON.stringify({
      version: 1,
      source: 'app',
      route: { provider: 'cloud' },
      tone: 'default',
      translationTarget: null,
      language: null,
      localModel: null,
      cleanupEnabled: true,
      usageIdentity: null,
      profile,
    });

    expect(() => decodeNativeTakeContext(context)).toThrow();
    expect(() =>
      decodeNativeTakeContext(
        JSON.stringify({ ...JSON.parse(context), profile: { ...profile, fallback: undefined } }),
      ),
    ).not.toThrow();
  });
});
