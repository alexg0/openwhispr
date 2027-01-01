import { Platform } from 'react-native';
import { gatherKeyboardDirectInputs } from '@/lib/keyboardDirectInputs';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { useDictionaryStore } from '@/store/useDictionaryStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import { buildKeyboardDirectConfig } from '@/lib/keyboardDirectSync';
import { useSharedDictionaryStore } from '@/store/useSharedDictionaryStore';
import { useSnippetsStore } from '@/store/useSnippetsStore';

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(() => true),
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
  readKeyboardLocalEngine: jest.fn(() => ({ engine: 'parakeet', version: 'ribbon-1' })),
  refreshKeyboardLocalEngine: jest.fn(),
  subscribeKeyboardLocalEngine: jest.fn(() => jest.fn()),
}));

// The fresh keyboard snapshot is built from the real routing and the real inputs, so a profile
// decision that the app and the keyboard read differently shows up here.
describe('the keyboard snapshot for a saved on-device default-cleanup profile', () => {
  const { DEFAULT_DICTATION_PROFILES } = jest.requireActual('@/lib/dictationProfiles');
  const offline = DEFAULT_DICTATION_PROFILES.find((p: { id: string }) => p.id === 'offline');

  const originalOS = Platform.OS;
  const originalVersion = Object.getOwnPropertyDescriptor(Platform, 'Version');
  beforeEach(() => {
    Platform.OS = 'ios';
    Object.defineProperty(Platform, 'Version', { configurable: true, value: '26.1' });
  });
  afterEach(() => {
    Platform.OS = originalOS;
    if (originalVersion) Object.defineProperty(Platform, 'Version', originalVersion);
  });

  function snapshotFor(cleanup: { prompt?: string }, extra: Record<string, unknown> = {}) {
    useAuthStore.setState({
      user: { id: 'u1', email: 'a@b.co', isAnonymous: false } as never,
      sessionCookie: 'session=abc',
    });
    useProcessingModeStore.setState({ activeMode: 'cloud' });
    useConfigStore.setState({
      config: {
        defaultMode: 'cloud',
        languages: ['en'],
        cleanupEnabled: true,
        inference: { dictation: { mode: 'openwhispr' }, cleanup: { mode: 'openwhispr' } },
        dictationProfiles: {
          activeId: 'mine',
          profiles: [{ ...offline, id: 'mine', builtIn: false, cleanup }],
        },
        ...extra,
      },
    });
    return buildKeyboardDirectConfig({
      ...gatherKeyboardDirectInputs(),
      supportsAppleCleanup: true,
      appleIntelligenceEnabled: true,
    });
  }

  it('sends no Apple cleanup and dictates in place for a profile whose prompt was never set', () => {
    const config = snapshotFor({});
    expect(config.appleCleanup).toBeNull();
    expect(config.dictationHandoff).toBeUndefined();
    expect(config.enabled).toBe(true);
  });

  it('sends no Apple cleanup for the built-in prompt', () => {
    const { OFFLINE_CLEANUP_PROMPT } = jest.requireActual('@/lib/dictationProfiles');
    const config = snapshotFor({ prompt: OFFLINE_CLEANUP_PROMPT });
    expect(config.appleCleanup).toBeNull();
    expect(config.dictationHandoff).toBeUndefined();
    expect(config.enabled).toBe(true);
  });

  it('hands a prompt the user wrote to the app and keeps the independent wand', () => {
    const config = snapshotFor({ prompt: 'Fix commas only.\n\n${output}' });
    expect(config.dictationHandoff).toBe(true);
    expect(config.assistant).not.toBeNull();
  });
});
