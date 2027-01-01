import {
  DEFAULT_DICTATION_PROFILES,
  isOfflineProfile,
  resolveDictationProfile,
} from '@/lib/dictationProfiles';
import {
  buildKeyboardDirectConfig,
  startKeyboardDirectSync,
  type KeyboardDirectInputs,
} from '@/lib/keyboardDirectSync';
import { decodeNativeTakeContext } from '@/lib/nativeKeyboardContext';

// Release boundary: the Offline profile reaches no server from either keyboard path, and the
// withheld Automatic profile cannot be started from a saved take.
jest.mock('@/lib/keyboardOpenAICredentialSync', () => ({
  startKeyboardOpenAIKeySync: () => ({ share: () => {}, stop: () => {} }),
}));
jest.mock('@/services/agent/composerContext', () => ({
  buildKeyboardCalendarContext: () => null,
}));
jest.mock('@/lib/keyboardDirectOpenAI', () => ({
  KEYBOARD_BYOK_GUEST: 'device:keyboard-openai',
  KEYBOARD_OPENAI_CREDENTIAL: 'provider.openai',
  KEYBOARD_OPENAI_ENDPOINT: 'https://api.openai.com/v1',
  keyboardOpenAIOwner: () => null,
  keyboardOpenAIRoute: () => null,
  policyAllowsKeyboardOpenAI: () => false,
}));
jest.mock('@/lib/accountAccess', () => ({
  requiresRealAccount: (user: { id?: string; isAnonymous?: boolean } | null | undefined) =>
    !user?.id || Boolean(user.isAnonymous),
}));
jest.mock('@/lib/keyboardDirectInputs', () => ({ gatherKeyboardDirectInputs: jest.fn() }));
jest.mock('react-native', () => ({
  Platform: require('./reactNativePlatformMock').mockIosPlatform,
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: { setItem: jest.fn(() => true), removeItem: jest.fn(() => true) },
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

// The emission boundary: the JSON the app really writes to the App Group for the keyboard, read
// back as the extension would, with the real sync loop in between.
describe('what the sync writes to the keyboard', () => {
  function written(inputs: KeyboardDirectInputs): Record<string, unknown> {
    const writes: string[] = [];
    const stop = startKeyboardDirectSync({
      gather: () => inputs,
      subscribe: () => () => {},
      write: (json) => {
        writes.push(json);
        return true;
      },
      mirrorPauseOtherAudio: () => true,
    });
    stop();
    expect(writes).toHaveLength(1);
    return JSON.parse(writes[0]) as Record<string, unknown>;
  }

  it('writes no account, word or route for an Offline take handed to the app', () => {
    const json = JSON.stringify(written(offlineInputs({ profileNeedsApp: true })));

    expect(json).not.toContain('u1');
    expect(json).not.toContain('Kubernetes');
    expect(json).not.toContain('notes');
    expect(JSON.parse(json)).toMatchObject({ enabled: false, disabledReason: 'custom_prompt' });
  });

  it('writes the wand and nothing of the dictation for a Cloud profile the app must run', () => {
    const config = written(
      offlineInputs({
        route: { provider: 'cloud', cleanupMode: 'openwhispr', cleanupUnavailable: false },
        localEngine: undefined,
        profileNeedsApp: true,
        assistant: {
          onCloud: true,
          dictionary: { personal: ['Zorblax'], shared: [] },
          language: null,
          usesCalendar: false,
        },
      } as Partial<KeyboardDirectInputs>),
    );

    expect(config).toMatchObject({ enabled: true, dictationHandoff: true, userId: 'u1' });
    expect(config.assistant).not.toBeNull();
    expect(JSON.stringify(config.dictionary)).not.toContain('Kubernetes');
    expect(config.speechPrompt).toBe('');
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
