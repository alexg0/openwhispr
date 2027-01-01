import { Platform } from 'react-native';
import { gatherKeyboardDirectInputs } from '@/lib/keyboardDirectInputs';
import { startKeyboardDirectSync } from '@/lib/keyboardDirectSync';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { useCustomPromptsStore, getActiveCustomCleanupPrompt } from '@/store/useCustomPromptsStore';
import { useDictionaryStore } from '@/store/useDictionaryStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import { useSharedDictionaryStore } from '@/store/useSharedDictionaryStore';
import { useSnippetsStore } from '@/store/useSnippetsStore';

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(() => true),
    removeItem: jest.fn(() => true),
    supportsKeyboardDirectDictation: true,
    supportsKeyboardDirectPauseAudio: true,
    supportsKeyboardAppleCleanup: true,
  },
  APP_GROUP_KEYS: {},
}));

import { AppGroupStorage } from '../../../modules/app-group-storage/src';

jest.mock('@/store/useGoogleCalendarStore', () => {
  const { create } = require('zustand');
  return { useGoogleCalendarStore: create(() => ({ accounts: [] })) };
});
jest.mock('@/lib/accountAccess', () => ({
  requiresRealAccount: (user: { id?: string; isAnonymous?: boolean } | null | undefined) =>
    !user?.id || Boolean(user.isAnonymous),
}));

jest.mock('@/lib/apiClient', () => ({
  getClientVersionHeader: jest.fn(() => ({ 'x-openwhispr-version': '1.2.6' })),
}));

jest.mock('@/services/storage/StorageService', () => ({
  StorageService: { saveConfig: jest.fn(async () => {}) },
}));

jest.mock('@/store/useAuthStore', () => {
  const { create } = jest.requireActual('zustand');
  return { useAuthStore: create(() => ({ user: null, sessionCookie: null })) };
});

jest.mock('@/store/useDictionaryStore', () => {
  const { create } = jest.requireActual('zustand');
  return { useDictionaryStore: create(() => ({ entries: [], isLoaded: true })) };
});

jest.mock('@/store/useSharedDictionaryStore', () => {
  const { create } = jest.requireActual('zustand');
  return {
    useSharedDictionaryStore: create(() => ({
      hints: { space: [], workspace: [] },
      hiddenOnlyKeys: new Set<string>(),
    })),
  };
});

jest.mock('@/store/useSnippetsStore', () => {
  const { create } = jest.requireActual('zustand');
  return { useSnippetsStore: create(() => ({ entries: [], isLoaded: true })) };
});

jest.mock('@/store/useCustomPromptsStore', () => {
  const { create } = jest.requireActual('zustand');
  return {
    useCustomPromptsStore: create(() => ({ prompts: [] })),
    getActiveCustomCleanupPrompt: jest.fn(() => undefined),
  };
});

jest.mock('@/store/useUsageStore', () => {
  const { create } = jest.requireActual('zustand');
  return {
    useUsageStore: create(() => ({ usage: null, ownerKey: null })),
    getUsageOwnerKey: jest.fn(() => null),
  };
});

jest.mock('@/lib/keyboardLocalEngine', () => ({
  hasResolvedKeyboardLocalEngine: jest.fn(() => true),
  readKeyboardLocalEngine: jest.fn(() => ({ engine: 'parakeet', version: 'v3' })),
  refreshKeyboardLocalEngine: jest.fn(),
  subscribeKeyboardLocalEngine: jest.fn(() => jest.fn()),
}));

// Release boundary, through the production entries: the real stores, the real routing and the real
// sync loop write the JSON the keyboard reads. Nothing between the saved profile and that JSON is
// replaced, so an Offline profile cannot leave a server route, an account or a word in it.
beforeAll(() => {
  Object.defineProperty(Platform, 'Version', { configurable: true, value: '26.0' });
});

describe('the keyboard config the app writes for a saved profile', () => {
  const user = { id: 'user-1', email: 'a@example.com', isAnonymous: false } as NonNullable<
    ReturnType<typeof useAuthStore.getState>['user']
  >;

  function written(profile: Record<string, unknown>, mode: 'cloud' | 'private'): any {
    useAuthStore.setState({ user, sessionCookie: 'session=abc' });
    useProcessingModeStore.setState({ activeMode: mode });
    useConfigStore.setState({
      config: {
        defaultMode: mode,
        languages: ['en'],
        cleanupEnabled: true,
        dictationProfiles: { activeId: 'p', profiles: [{ id: 'p', name: 'P', ...profile }] },
      } as never,
    });
    useDictionaryStore.setState({ entries: [{ word: 'Zorblax' }] as never, isLoaded: true });
    const writes: string[] = [];
    const stop = startKeyboardDirectSync({
      gather: gatherKeyboardDirectInputs,
      subscribe: () => () => {},
      write: (json) => (writes.push(json), true),
      mirrorPauseOtherAudio: () => true,
    });
    stop();
    expect(writes).toHaveLength(1);
    return JSON.parse(writes[0]);
  }

  const offline = { speech: { kind: 'local' }, text: { kind: 'local' }, cleanup: {} };

  it('keeps an Offline profile in place on this phone and the wand on, with no app launch', () => {
    const config = written(offline, 'cloud');

    expect(config).toMatchObject({ enabled: true, engine: 'local' });
    expect(config).not.toHaveProperty('dictationHandoff');
    expect(config.local).not.toBeNull();
    expect(config.assistant).not.toBeNull();
    expect(config.cleanup.enabled).toBe(false);
    expect(config.translation.enabled).toBe(false);
  });

  it('keeps an Offline profile on this phone, in place, when Local Mode is already the base', () => {
    const config = written(offline, 'private');

    expect(config).toMatchObject({ enabled: true, engine: 'local' });
    expect(config).not.toHaveProperty('dictationHandoff');
    expect(config.cleanup.enabled).toBe(false);
    expect(config.translation.enabled).toBe(false);
    expect(config.assistant).toBeNull();
  });

  it('hands an Offline profile with its own prompt to the app and writes no dictation word, model or server work', () => {
    const config = written({ ...offline, cleanup: { prompt: 'Write it as a haiku.' } }, 'cloud');

    expect(config.dictionary.personal).toEqual([]);
    expect(config.speechPrompt).toBe('');
    expect(config).toMatchObject({ local: null, appleCleanup: null, snippets: [] });
    expect(config.cleanup.enabled).toBe(false);
    expect(config.translation.enabled).toBe(false);
  });
});
