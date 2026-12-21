import React from 'react';
import { act, render } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

// Coming back from iOS Settings during onboarding's keyboard step must show "Did you enable the
// keyboard?", which lives in the step's own state. While the root layout renders onboarding
// instead of its Stack, any route change makes expo-router replace its own root route and
// remount this layout, so the step starts over: a resume that navigated Home did exactly that.

const mockNavigateHome = jest.fn();
let mockOnboardingMounts = 0;
// Stable functions: the layout's startup effect depends on these selectors' identity.
const mockAuth = {
  isInitialized: true,
  user: null,
  isGuest: false,
  initialize: () => undefined,
};
const mockOnboarding = { hydrated: true, finished: false, hydrate: async () => undefined };

jest.mock('../../global.css', () => ({}));
jest.mock('expo-router', () => ({
  Stack: Object.assign(() => null, { Screen: () => null }),
  router: {
    replace: jest.fn(),
    navigate: jest.fn(),
    push: jest.fn(),
    dismissTo: jest.fn(),
    dismissAll: jest.fn(),
    back: jest.fn(),
  },
  useSegments: () => [],
}));
jest.mock('expo-router/react-navigation', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
  DarkTheme: {},
  DefaultTheme: {},
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));
jest.mock('expo-font', () => ({ useFonts: () => [true] }));
jest.mock('@expo-google-fonts/space-grotesk', () => ({
  SpaceGrotesk_400Regular: 'sg4',
  SpaceGrotesk_500Medium: 'sg5',
  SpaceGrotesk_600SemiBold: 'sg6',
  SpaceGrotesk_700Bold: 'sg7',
}));
jest.mock('@/lib/sentry', () => ({
  initSentry: () => undefined,
  Sentry: { wrap: (component: unknown) => component, captureException: () => undefined },
}));
jest.mock('@/lib/appsflyer', () => ({
  initAppsFlyer: () => undefined,
  recheckAppsFlyerTrackingAuthorization: async () => undefined,
  refreshAppsFlyerTrackingAuthorization: async () => undefined,
}));
jest.mock('@/lib/productEvents', () => ({ initProductEvents: () => undefined }));
jest.mock('@/lib/sharedCallImport', () => ({
  isConfigHydrated: () => true,
  startSharedCallImportOutbox: () => () => undefined,
  startSharedCallImportOwnerSync: () => () => undefined,
}));
jest.mock('@/lib/sharedCallImportLink', () => ({
  consumePendingSharedImportId: () => null,
}));
jest.mock('@/lib/keyboardFullAccessProbe', () => ({
  startKeyboardFullAccessProbe: () => () => undefined,
}));
jest.mock('@/lib/appResume', () => ({ resolveResumeAction: () => ({ refreshUsage: false }) }));
jest.mock('@/lib/navigateHome', () => ({ navigateHome: () => undefined }));
jest.mock('@/db/migrate', () => ({ runMigrations: () => undefined }));
jest.mock('@/sync/syncEngine', () => ({ initSyncTriggers: () => undefined }));
// The store loads Sentry, whose ESM build Jest here can't require; nothing in this test reports.
jest.mock('@sentry/react-native', () => ({
  addBreadcrumb: jest.fn(),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
}));
jest.mock('@/lib/authClient', () => ({ getCachedSession: async () => null }));
jest.mock('@/lib/keyboardToneSync', () => ({ startKeyboardToneSync: () => () => undefined }));
jest.mock('@/lib/keyboardTranslationSync', () => ({
  startKeyboardTranslationSync: () => () => undefined,
}));
jest.mock('@/lib/keyboardAgentSync', () => ({ startKeyboardAgentSync: () => () => undefined }));
jest.mock('@/lib/keyboardCredentialSync', () => ({
  startKeyboardCredentialSync: () => () => undefined,
}));
jest.mock('@/lib/keyboardTypingSync', () => ({ startKeyboardTypingSync: () => () => undefined }));
jest.mock('@/lib/keyboardDirectSync', () => ({ startKeyboardDirectSync: () => () => undefined }));
jest.mock('@/lib/keyboardDirectOutbox', () => ({
  startKeyboardDirectOutbox: () => () => undefined,
}));
jest.mock('@/lib/keyboardFullAccessProbe', () => ({
  startKeyboardFullAccessProbe: () => () => undefined,
}));
jest.mock('@/lib/navigateHome', () => ({
  navigateHome: (fromTabs: boolean) => mockNavigateHome(fromTabs),
}));
jest.mock('@/db/migrate', () => ({ runMigrations: () => undefined }));
jest.mock('@/sync/syncEngine', () => ({ initSyncTriggers: () => undefined }));
jest.mock('@/services/providers/ProviderCredentials', () => ({
  eraseProviderCredentialsFromPreviousInstall: async () => undefined,
}));
jest.mock('@/components/superwall/OpenWhisprSuperwallProvider', () => ({
  OpenWhisprSuperwallProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/notes/MeetingSessionProvider', () => ({
  MeetingSessionProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/notes/MeetingInProgressBar', () => ({ MeetingInProgressBar: () => null }));
jest.mock('@/components/features/AnimatedSplash', () => ({ AnimatedSplash: () => null }));
jest.mock('@/components/ui/PermissionAlert', () => ({ PermissionAlertMount: () => null }));
jest.mock('@/screens/AuthScreen', () => () => null);
jest.mock('@/screens/onboarding/OnboardingFlow', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    OnboardingFlow: () => {
      useEffect(() => {
        mockOnboardingMounts += 1;
      }, []);
      return null;
    },
  };
});
jest.mock('@/hooks/useKeyboardHandoff', () => ({ useKeyboardHandoff: () => undefined }));
jest.mock('@/hooks/useRevenueCatIdentity', () => ({ useRevenueCatIdentity: () => undefined }));
jest.mock('@/hooks/useAffiliateAttribution', () => ({ useAffiliateAttribution: () => undefined }));
jest.mock('@/hooks/useAnonymousOnboardingSession', () => ({
  useAnonymousOnboardingSession: () => undefined,
}));
jest.mock('@/hooks/useGuestPrivateMode', () => ({ useGuestPrivateMode: () => undefined }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: (select: (state: typeof mockAuth) => unknown) => select(mockAuth),
}));
jest.mock('@/store/useConfigStore', () => {
  const state = { config: null, isLoading: true, loadConfig: async () => undefined };
  return {
    useConfigStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => state,
      subscribe: () => () => undefined,
    }),
  };
});
jest.mock('@/store/useOnboardingStore', () => ({
  useOnboardingStore: (select: (state: typeof mockOnboarding) => unknown) => select(mockOnboarding),
}));
jest.mock('@/store/useGoogleCalendarStore', () => ({
  startCalendarAccountObserver: () => () => undefined,
}));
jest.mock('@/store/useKeyboardRecoveryStore', () => ({ consumeRecoveryDeepLink: () => false }));
jest.mock('@/store/useCustomPromptsStore', () => ({ startRetiredPromptSweep: () => undefined }));
jest.mock('@/store/useUsageStore', () => ({ useUsageStore: { getState: () => ({}) } }));

import { router } from 'expo-router';
import RootLayout from '../_layout';

const routerMethods = Object.values(router) as jest.Mock[];

let appStateListeners: ((state: AppStateStatus) => void)[] = [];

beforeEach(() => {
  appStateListeners = [];
  mockNavigateHome.mockClear();
  for (const method of routerMethods) method.mockClear();
  mockOnboardingMounts = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function returnFromBackground(): Promise<void> {
  await act(async () => {
    for (const listener of appStateListeners) listener('background');
  });
  await act(async () => {
    for (const listener of appStateListeners) listener('active');
  });
}

describe('RootLayout on a return from the background', () => {
  it('leaves onboarding mounted where it is, so its step keeps its own state', async () => {
    render(<RootLayout />);
    expect(mockOnboardingMounts).toBe(1);

    await returnFromBackground();

    expect(mockNavigateHome).not.toHaveBeenCalled();
    for (const method of routerMethods) expect(method).not.toHaveBeenCalled();
    expect(mockOnboardingMounts).toBe(1);
  });
});
