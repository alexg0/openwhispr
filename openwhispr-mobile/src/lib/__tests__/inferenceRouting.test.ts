import { DEFAULT_DICTATION_PROFILES, OFFLINE_CLEANUP_PROMPT } from '@/lib/dictationProfiles';
const mockGetPolicy = jest.fn();
jest.mock('@/services/providers/ProviderPolicy', () => ({
  getProviderPolicy: (): Promise<unknown> => mockGetPolicy(),
}));
import {
  getInferenceSelection,
  getTranscriptionProvider,
  snapshotTranscriptionJob,
  snapshotProfileJob,
  getDictationLocalModel,
  activeProfileNeedsApp,
  resolveMobileProviderRoute,
  activeOfflineCleanupPrompt,
} from '../inferenceRouting';
const mockState = { config: { defaultMode: 'cloud', inference: {} } as Record<string, unknown> };
const mockProcessing = { activeMode: 'cloud' };
jest.mock('@/store/useConfigStore', () => ({ useConfigStore: { getState: () => mockState } }));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => mockProcessing },
}));
let mockUser: { id: string; isAnonymous: boolean } | null = null;
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: mockUser }) },
}));

// A keyboard recording also snapshots the voice assistant's route for a wand job.
const KEYBOARD_TEXT_SCOPES = ['cleanup', 'agent'] as const;

describe('mobile inference routing', () => {
  beforeEach(() => {
    mockState.config = { defaultMode: 'cloud', inference: {} };
    mockProcessing.activeMode = 'cloud';
    mockUser = null;
  });
  it('keeps a profile that only sets speech request JSON while both stages follow settings', () => {
    mockState.config = {
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            speechOptions: { customJson: '{"temperature": 0}' },
          },
        ],
      },
    };
    expect(snapshotProfileJob(true)?.profile?.speechOptions).toEqual({
      customJson: '{"temperature": 0}',
    });
  });

  it('sends a profile that follows settings to the saved BYOK speech model with its speech JSON while cleanup stays Cloud', () => {
    mockState.config = {
      defaultMode: 'cloud',
      inference: {
        dictation: {
          mode: 'providers',
          providerId: 'groq',
          modelId: 'whisper-large-v3-turbo',
          credentialRef: 'provider.groq',
        },
        cleanup: { mode: 'openwhispr' },
      },
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            speechOptions: { customJson: '{"temperature": 0.2}' },
          },
        ],
      },
    };
    const job = snapshotProfileJob(true);
    expect(job?.provider).toBe('byok');
    expect(job?.inferenceRoute).toMatchObject({ providerId: 'groq', scope: 'dictation' });
    expect(job?.cleanupRoute).toMatchObject({ mode: 'openwhispr', scope: 'cleanup' });
    expect(job?.profile?.speechOptions).toEqual({ customJson: '{"temperature": 0.2}' });
  });

  it("runs dictation on the active profile's on-device model, not the AI Models pick, unless Local Mode", () => {
    mockState.config = {
      defaultMode: 'cloud',
      inference: { dictation: { mode: 'local', modelId: 'whisper-base' } },
      dictationProfiles: { activeId: 'offline', profiles: [] },
    };
    expect(getDictationLocalModel()).toBe('parakeet-v3');
    mockProcessing.activeMode = 'private';
    expect(getDictationLocalModel()).toBe('whisper-base');
  });

  it('reports a profile with its own prompt or request JSON as needing the app, never a plain one', () => {
    const profiles = (extra: Record<string, unknown>): Record<string, unknown> => ({
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            ...extra,
          },
        ],
      },
    });
    mockState.config = profiles({});
    expect(activeProfileNeedsApp()).toBe(false);
    mockState.config = profiles({ cleanup: { prompt: 'Be terse: ${output}' } });
    expect(activeProfileNeedsApp()).toBe(true);
    mockState.config = profiles({ speechOptions: { customJson: '{"temperature": 0.2}' } });
    expect(activeProfileNeedsApp()).toBe(true);
    mockProcessing.activeMode = 'private';
    expect(activeProfileNeedsApp()).toBe(false);
  });

  it('keeps in-place dictation on the keyboard when the only options belong to a stage that sends nothing', () => {
    const only = (extra: Record<string, unknown>): Record<string, unknown> => ({
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            ...extra,
          },
        ],
      },
    });
    mockState.config = only({
      text: { kind: 'none' },
      cleanup: { prompt: 'Be terse: ${output}', temperature: 0.3 },
    });
    expect(activeProfileNeedsApp()).toBe(false);
    mockState.config = only({
      speech: { kind: 'local', modelId: 'parakeet-v3' },
      speechOptions: { customJson: '{"temperature": 0.2}' },
    });
    expect(activeProfileNeedsApp()).toBe(false);
    mockState.config = only({ cleanup: { temperature: 0.3 } });
    expect(activeProfileNeedsApp()).toBe(true);
  });

  it('keeps dictation on the keyboard when global cleanup is off, the speech model is inherited from AI Models, or the Offline prompt is the built-in one', () => {
    const mine = (extra: Record<string, unknown>, inference: Record<string, unknown> = {}) => ({
      defaultMode: 'cloud',
      inference,
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'settings' },
            cleanup: {},
            ...extra,
          },
        ],
      },
    });
    mockState.config = { ...mine({ cleanup: { prompt: 'Be terse: ${output}' } }) };
    expect(activeProfileNeedsApp()).toBe(true);
    mockState.config = {
      ...mine({ cleanup: { prompt: 'Be terse: ${output}' } }),
      cleanupEnabled: false,
    };
    expect(activeProfileNeedsApp()).toBe(false);
    mockState.config = mine({ speechOptions: { customJson: '{"temperature": 0.2}' } });
    expect(activeProfileNeedsApp()).toBe(true);
    mockState.config = mine(
      { speechOptions: { customJson: '{"temperature": 0.2}' } },
      { dictation: { mode: 'local', modelId: 'parakeet-v3' } },
    );
    expect(activeProfileNeedsApp()).toBe(false);
    mockState.config = {
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: { activeId: 'offline', profiles: [] },
    };
    expect(activeProfileNeedsApp()).toBe(false);
    const offline = DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'offline')!;
    mockState.config = {
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: {
        activeId: 'offline',
        profiles: [
          { ...offline, cleanup: { prompt: `${OFFLINE_CLEANUP_PROMPT}\nAlways be brief.` } },
        ],
      },
    };
    expect(activeProfileNeedsApp()).toBe(true);
  });

  it('does not opt existing configuration into providers', () => {
    expect(getInferenceSelection('dictation')).toBeUndefined();
    expect(getTranscriptionProvider('dictation')).toBe('cloud');
  });
  it('resolves independently selected upload provider', () => {
    mockState.config.inference = {
      upload: {
        mode: 'providers',
        providerId: 'groq',
        modelId: 'whisper-large-v3-turbo',
        credentialRef: 'provider.groq',
      },
    };
    expect(getTranscriptionProvider('upload')).toBe('byok');
    expect(getTranscriptionProvider('dictation')).toBe('cloud');
  });
  it('keeps private mode on-device despite saved provider settings', () => {
    mockState.config.inference = { dictation: { mode: 'providers', providerId: 'openai' } };
    mockProcessing.activeMode = 'private';
    expect(getTranscriptionProvider('dictation')).toBe('local');
  });
  it('does not reuse dictation providers for unconfigured uploads', () => {
    mockProcessing.activeMode = 'providers';
    mockState.config.inference = { dictation: { mode: 'providers', providerId: 'openai' } };
    expect(getTranscriptionProvider('dictation')).toBe('byok');
    expect(getTranscriptionProvider('upload')).toBe('cloud');
  });
});

it('snapshots a job before settings change', () => {
  mockProcessing.activeMode = 'providers';
  mockState.config.inference = {
    dictation: {
      mode: 'providers',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      credentialRef: 'provider.groq',
    },
  };
  const snapshot = snapshotTranscriptionJob('dictation');
  mockState.config.inference = { dictation: { mode: 'openwhispr' } };
  expect(snapshot.provider).toBe('byok');
  expect(snapshot.inferenceRoute?.providerId).toBe('groq');
});

it('freezes explicit Cloud cleanup and separate agent selection for a BYOK recording', () => {
  mockProcessing.activeMode = 'cloud';
  mockState.config.inference = {
    dictation: {
      mode: 'providers',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      credentialRef: 'provider.groq',
    },
    cleanup: { mode: 'openwhispr' },
    agent: {
      mode: 'providers',
      providerId: 'openai',
      modelId: 'gpt-4.1-mini',
      credentialRef: 'provider.openai',
    },
  };
  const snapshot = snapshotTranscriptionJob('dictation', KEYBOARD_TEXT_SCOPES);
  expect(snapshot.cleanupRoute).toEqual({ mode: 'openwhispr', scope: 'cleanup' });
  expect(snapshot.agentRoute).toMatchObject({
    mode: 'providers',
    scope: 'agent',
    providerId: 'openai',
  });
});

it('freezes legacy Cloud text routes rather than rereading later provider settings', () => {
  mockProcessing.activeMode = 'cloud';
  mockState.config.inference = {};
  const snapshot = snapshotTranscriptionJob('dictation', KEYBOARD_TEXT_SCOPES);
  expect(snapshot.cleanupRoute).toEqual({ mode: 'openwhispr', scope: 'cleanup' });
  expect(snapshot.agentRoute).toEqual({ mode: 'openwhispr', scope: 'agent' });
});

it('rechecks private mode after awaiting workspace policy', async () => {
  mockProcessing.activeMode = 'cloud';
  let resolvePolicy!: (value: unknown) => void;
  mockGetPolicy.mockReturnValue(
    new Promise((resolve): void => {
      resolvePolicy = resolve;
    }),
  );
  const pending = resolveMobileProviderRoute('agent', {
    mode: 'providers',
    providerId: 'openai',
    modelId: 'gpt-4.1-mini',
    credentialRef: 'provider.openai',
  });
  mockProcessing.activeMode = 'private';
  resolvePolicy({ status: 'unmanaged' });
  await expect(pending).rejects.toThrow('Private content');
});

it('refuses a persisted selection for a provider the mobile build does not ship', async () => {
  mockGetPolicy.mockResolvedValue({ status: 'unmanaged' });
  await expect(
    resolveMobileProviderRoute('dictation', {
      mode: 'providers',
      providerId: 'deepgram',
      modelId: 'nova-3',
      credentialRef: 'provider.deepgram',
    }),
  ).rejects.toMatchObject({
    message: 'This provider does not support the selected workflow.',
    retryable: false,
    code: 'PROVIDER_UNSUPPORTED',
  });
});

it('marks text stages unavailable for an unsupported provider instead of falling back', () => {
  mockProcessing.activeMode = 'cloud';
  mockState.config.inference = {
    dictation: {
      mode: 'providers',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      credentialRef: 'provider.groq',
    },
    cleanup: {
      mode: 'providers',
      providerId: 'xai',
      modelId: 'grok-4',
      credentialRef: 'provider.xai',
    },
  };
  const snapshot = snapshotTranscriptionJob('dictation');
  expect(snapshot.cleanupRoute).toBeUndefined();
  expect(snapshot.cleanupUnavailable).toBe(
    'Complete cleanup provider setup in AI Models. Your raw transcript is saved.',
  );
});

it('re-snapshots Cloud text stages for a consented cloud fallback', () => {
  mockProcessing.activeMode = 'private';
  mockState.config.inference = {};
  const { snapshotTextInference } =
    require('../inferenceRouting') as typeof import('../inferenceRouting');
  expect(snapshotTextInference('cloud')).toEqual({
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
});

// Dictation and uploads only clean; the voice assistant's route is for the keyboard's wand jobs.
it.each(['dictation', 'upload'] as const)('leaves the voice assistant out of a %s job', (scope) => {
  mockProcessing.activeMode = 'cloud';
  mockState.config.inference = { agent: OPENAI_TEXT };
  const snapshot = snapshotTranscriptionJob(scope);
  expect(snapshot.cleanupRoute).toEqual({ mode: 'openwhispr', scope: 'cleanup' });
  expect(snapshot).not.toHaveProperty('agentRoute');
  expect(snapshot).not.toHaveProperty('agentUnavailable');
});

it('refuses Bring Your Own Key dictation with no provider chosen instead of using Cloud', () => {
  mockProcessing.activeMode = 'providers';
  mockState.config.inference = {};
  expect(getTranscriptionProvider('dictation')).toBe('byok');
  expect(() => snapshotTranscriptionJob('dictation')).toThrow(
    expect.objectContaining({
      message: 'Choose a transcription provider in AI Models.',
      retryable: false,
    }),
  );
});

it('marks text stages unavailable, never Cloud, for BYOK dictation with no text choice', () => {
  mockProcessing.activeMode = 'providers';
  mockState.config.inference = {
    dictation: {
      mode: 'providers',
      providerId: 'groq',
      modelId: 'whisper-large-v3-turbo',
      credentialRef: 'provider.groq',
    },
  };
  const snapshot = snapshotTranscriptionJob('dictation', KEYBOARD_TEXT_SCOPES);
  expect(snapshot.cleanupRoute).toBeUndefined();
  expect(snapshot.agentRoute).toBeUndefined();
  expect(snapshot.cleanupUnavailable).toBe(
    'Choose a cleanup provider in AI Models. Your raw transcript is saved.',
  );
  expect(snapshot.agentUnavailable).toBe(
    'Choose a voice assistant provider in AI Models. Your raw transcript is saved.',
  );
});

const OPENAI_TEXT = {
  mode: 'providers' as const,
  providerId: 'openai',
  modelId: 'gpt-5-mini',
  credentialRef: 'provider.openai',
};

// Local Mode keeps dictation on this phone; cleanup runs what is saved for it, and so does the voice
// assistant, which has no on-device version.
it.each([
  ['a provider', OPENAI_TEXT, { mode: 'providers', providerId: 'openai', modelId: 'gpt-5-mini' }],
  ['OpenWhispr Cloud', { mode: 'openwhispr' }, { mode: 'openwhispr' }],
  ['On-Device', { mode: 'local' }, { mode: 'local' }],
])('cleans a Local Mode recording with %s saved for cleanup there', (_label, cleanup, route) => {
  mockProcessing.activeMode = 'private';
  mockUser = { id: 'u', isAnonymous: false };
  mockState.config.inference = { dictation: { mode: 'local' }, cleanup, agent: OPENAI_TEXT };
  const snapshot = snapshotTranscriptionJob('dictation', KEYBOARD_TEXT_SCOPES);
  expect(snapshot.provider).toBe('local');
  expect(snapshot.cleanupRoute).toMatchObject({ ...route, scope: 'cleanup' });
  expect(snapshot.agentRoute).toMatchObject({
    mode: 'providers',
    providerId: 'openai',
    modelId: 'gpt-5-mini',
    scope: 'agent',
  });
});

it('runs a Local Mode voice assistant with nothing saved on OpenWhispr Cloud', () => {
  mockProcessing.activeMode = 'private';
  mockUser = { id: 'u', isAnonymous: false };
  mockState.config.inference = { dictation: { mode: 'local' } };
  const snapshot = snapshotTranscriptionJob('dictation', KEYBOARD_TEXT_SCOPES);
  expect(snapshot.provider).toBe('local');
  expect(snapshot.agentRoute).toEqual({ mode: 'openwhispr', scope: 'agent' });
});

// With nothing saved, Local Mode cleans on OpenWhispr Cloud only for a signed-in account.
it.each([
  ['a signed-in account', { id: 'u', isAnonymous: false }, 'openwhispr'],
  ['an anonymous session', { id: 'a', isAnonymous: true }, 'local'],
  ['no session', null, 'local'],
])('cleans a Local Mode recording with nothing saved for %s', (_label, user, mode) => {
  mockProcessing.activeMode = 'private';
  mockUser = user;
  mockState.config.inference = { dictation: { mode: 'local' } };
  expect(snapshotTranscriptionJob('dictation').cleanupRoute).toEqual({ mode, scope: 'cleanup' });
});

// Cloud cleaning a transcript made on this phone needs a signed-in account, whatever the mode, so
// without one it is pinned here and left raw (cleanupRunsOnDevice is false for a Cloud choice).
it.each([
  ['an anonymous session', { id: 'a', isAnonymous: true }],
  ['no session', null],
])('keeps a saved Cloud cleanup of an On-Device transcript here for %s', (_label, user) => {
  mockUser = user;
  for (const mode of ['private', 'cloud'] as const) {
    mockProcessing.activeMode = mode;
    mockState.config.inference = { upload: { mode: 'local' }, cleanup: { mode: 'openwhispr' } };
    expect(snapshotTranscriptionJob('upload').cleanupRoute).toEqual({
      mode: 'local',
      scope: 'cleanup',
    });
  }
});

// Uploads in Local Mode run what is saved for them, or OpenWhispr Cloud when there is a session.
const HELD = { mode: 'openwhispr' };
it.each([
  ['nothing saved, with a session', undefined, { id: 'a', isAnonymous: true }, 'cloud'],
  ['nothing saved, with no session', undefined, null, 'local'],
  ['a provider saved', { mode: 'providers', providerId: 'groq' }, null, 'byok'],
  ['On-Device saved', { mode: 'local' }, { id: 'u', isAnonymous: false }, 'local'],
  ['Cloud saved, with no session', { mode: 'openwhispr' }, null, 'cloud'],
  ['Cloud held automatically, with a session', HELD, { id: 'a', isAnonymous: true }, 'cloud'],
  // Held when dictation left Cloud, before the user signed out and continued as a guest.
  ['Cloud held automatically, with no session', HELD, null, 'local'],
])('routes a Local Mode upload with %s', (_label, upload, user, provider) => {
  mockProcessing.activeMode = 'private';
  mockUser = user;
  mockState.config = {
    defaultMode: 'private',
    inference: upload ? { upload } : {},
    ...(upload === HELD ? { pinnedInference: ['upload'] } : {}),
  };
  expect(getTranscriptionProvider('upload')).toBe(provider);
  expect(getTranscriptionProvider('dictation')).toBe('local');
});

it('sends an On-Device upload outside Local Mode to the provider saved for cleanup', () => {
  mockProcessing.activeMode = 'cloud';
  mockState.config.inference = { upload: { mode: 'local' }, cleanup: OPENAI_TEXT };
  const snapshot = snapshotTranscriptionJob('upload');
  expect(snapshot.provider).toBe('local');
  expect(snapshot.cleanupRoute).toMatchObject({
    mode: 'providers',
    scope: 'cleanup',
    providerId: 'openai',
    modelId: 'gpt-5-mini',
  });
});

it('preserves local cleanup modelId across Cloud, BYOK, and On-Device transcription providers', () => {
  const { snapshotTextInference } =
    require('../inferenceRouting') as typeof import('../inferenceRouting');
  mockUser = { id: 'u', isAnonymous: false };
  mockProcessing.activeMode = 'cloud';

  for (const modelId of ['openwhispr-text-edit-0.8b-v1-q8_0', 'apple-fm'] as const) {
    mockState.config.inference = { cleanup: { mode: 'local', modelId } };
    for (const provider of ['cloud', 'byok', 'local'] as const) {
      expect(snapshotTextInference(provider).cleanupRoute).toEqual({
        mode: 'local',
        scope: 'cleanup',
        modelId,
      });
    }
  }
});

// OPEN-72 finding 3: the keyboard cleans with exactly the prompt the app sends for the Offline profile.
describe('activeOfflineCleanupPrompt', () => {
  beforeEach(() => {
    mockState.config = {
      defaultMode: 'cloud',
      inference: {},
      dictationProfiles: { activeId: 'offline', profiles: [] },
    };
    mockProcessing.activeMode = 'cloud';
  });

  it('is the built-in Offline prompt while the Offline profile is active', () => {
    expect(activeOfflineCleanupPrompt()).toBe(OFFLINE_CLEANUP_PROMPT);
  });

  it('is nothing when global cleanup is off', () => {
    mockState.config = { ...mockState.config, cleanupEnabled: false };
    expect(activeOfflineCleanupPrompt()).toBeUndefined();
  });

  it('is nothing in Local Mode, where the keyboard keeps its own prompt', () => {
    mockProcessing.activeMode = 'private';
    expect(activeOfflineCleanupPrompt()).toBeUndefined();
  });

  it('marks a saved Offline profile with no prompt as default cleanup too', () => {
    const { DEFAULT_DICTATION_PROFILES } = jest.requireActual('../dictationProfiles');
    const offline = DEFAULT_DICTATION_PROFILES.find((p: { id: string }) => p.id === 'offline');
    mockState.config = {
      ...mockState.config,
      dictationProfiles: {
        activeId: 'mine',
        profiles: [{ ...offline, id: 'mine', builtIn: false, cleanup: {} }],
      },
    };
    expect(activeOfflineCleanupPrompt()).toBe(OFFLINE_CLEANUP_PROMPT);
  });

  it('marks a saved profile that inherits local speech with an Apple text stage as default cleanup', () => {
    mockState.config = {
      ...mockState.config,
      inference: { dictation: { mode: 'local', modelId: 'parakeet-v3' } },
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            id: 'mine',
            name: 'Mine',
            speech: { kind: 'settings' },
            text: { kind: 'apple' },
            cleanup: {},
          },
        ],
      },
    };
    expect(activeOfflineCleanupPrompt()).toBe(OFFLINE_CLEANUP_PROMPT);
    expect(activeProfileNeedsApp()).toBe(false);
  });

  it('is nothing for an Offline profile whose prompt the user wrote', () => {
    const { DEFAULT_DICTATION_PROFILES } = jest.requireActual('../dictationProfiles');
    const offline = DEFAULT_DICTATION_PROFILES.find((p: { id: string }) => p.id === 'offline');
    mockState.config = {
      ...mockState.config,
      dictationProfiles: {
        activeId: 'mine',
        profiles: [
          {
            ...offline,
            id: 'mine',
            builtIn: false,
            cleanup: { prompt: 'Fix commas only.\n\n${output}' },
          },
        ],
      },
    };
    expect(activeOfflineCleanupPrompt()).toBeUndefined();
  });

  it('is nothing for a profile that is not Offline', () => {
    mockState.config = {
      ...mockState.config,
      dictationProfiles: { activeId: 'none', profiles: [] },
    };
    expect(activeOfflineCleanupPrompt()).toBeUndefined();
  });
});
