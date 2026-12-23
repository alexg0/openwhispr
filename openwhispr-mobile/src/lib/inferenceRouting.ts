import { useConfigStore } from '@/store/useConfigStore';
import { useProcessingModeStore } from '@/store/useProcessingModeStore';
import {
  type InferenceScope,
  type InferenceSelection,
  type InferenceRoute,
  type RouteErrorCode,
  resolveMobileInferenceRoute,
} from '@/lib/mobileProviders';
import type { TranscriptionProvider, TranscriptionRequest, TextInferenceSnapshot } from '@/types';
import { isLocalModelKey, type LocalModelKey } from '@/lib/localModelCatalog';
import { isLocalCleanupOptionKey } from '@/lib/localCleanupCatalog';
import { cloudAccessFor, unsetSelection, workflowSelection } from '@/lib/aiWorkflows';
import type { CloudAccess } from '@/lib/inferenceModes';
import {
  findDictationProfile,
  getActiveDictationProfile,
  isDefaultProfileCleanupPrompt,
  isOfflineProfile,
  OFFLINE_CLEANUP_PROMPT,
  resolveDictationProfile,
  type DictationProfile,
} from '@/lib/dictationProfiles';

export type ProviderRoute = Extract<InferenceRoute, { mode: 'providers' }>;

export function getInferenceSelection(scope: InferenceScope): InferenceSelection | undefined {
  return useConfigStore.getState().config?.inference?.[scope];
}

// The on-device model the user picked for a workflow; undefined means Automatic.
export function getPickedLocalModel(scope: 'dictation' | 'upload'): LocalModelKey | undefined {
  const selection = getInferenceSelection(scope);
  return selection?.mode === 'local' && isLocalModelKey(selection.modelId)
    ? selection.modelId
    : undefined;
}

/**
 * The on-device speech model a dictation runs on: the active profile's own choice when it names
 * one, else the AI Models pick. Local Mode ignores profiles, as `snapshotProfileJob` does.
 */
export function getDictationLocalModel(): LocalModelKey | undefined {
  const profile = getActiveDictationProfile(useConfigStore.getState().config?.dictationProfiles);
  if (profile && useProcessingModeStore.getState().activeMode !== 'private') {
    const resolved = resolveDictationProfile(profile, (id) =>
      findDictationProfile(useConfigStore.getState().config?.dictationProfiles, id),
    );
    if (resolved.localModel) return resolved.localModel;
  }
  return getPickedLocalModel('dictation');
}

/**
 * True when the active profile asks for something only the app can send: its own cleanup prompt,
 * effort or temperature, or request JSON for the speech model. The keyboard's direct path carries
 * none of these, so it hands such a take to the app, where the profile runs as saved.
 */
export function activeProfileNeedsApp(): boolean {
  const profile = getActiveDictationProfile(useConfigStore.getState().config?.dictationProfiles);
  if (!profile || useProcessingModeStore.getState().activeMode === 'private') return false;
  const resolved = resolveDictationProfile(profile, (id) =>
    findDictationProfile(useConfigStore.getState().config?.dictationProfiles, id),
  );
  const { cleanupOptions, speechOptions } = resolved;
  // Options of a stage that sends nothing are never sent, so they never take dictation from the
  // keyboard: cleanup options with cleanup off (the profile's None or the global switch), and
  // request JSON for an on-device speech model, whether the profile names it or inherits it.
  const cleanupSends =
    resolved.cleanupEnabled !== false && useConfigStore.getState().config?.cleanupEnabled !== false;
  const speechSends = resolved.dictation
    ? resolved.dictation.mode !== 'local'
    : getTranscriptionProvider('dictation') !== 'local';
  // The built-in Offline profile dictates in place and the snapshot carries its prompt
  // (`activeOfflineCleanupPrompt`); the default prompt types the recognizer's text on both sides, so
  // only an edited prompt needs the app.
  const ownPrompt =
    cleanupOptions.prompt?.trim() &&
    !(isOfflineProfile(resolved) && isDefaultProfileCleanupPrompt(cleanupOptions.prompt));
  return Boolean(
    (cleanupSends &&
      (ownPrompt ||
        cleanupOptions.reasoningEffort ||
        cleanupOptions.temperature !== undefined ||
        cleanupOptions.customJson)) ||
      (speechSends && speechOptions?.customJson),
  );
}

/**
 * The built-in Offline profile's cleanup prompt while that profile is in effect and cleanup runs.
 * The app cleans with this prompt, never the global custom one, so the keyboard's in-place cleanup
 * must carry the same text.
 */
export function activeOfflineCleanupPrompt(): string | undefined {
  const profiles = useConfigStore.getState().config?.dictationProfiles;
  const profile = getActiveDictationProfile(profiles);
  if (!profile || useProcessingModeStore.getState().activeMode === 'private') return undefined;
  const resolved = resolveDictationProfile(profile, (id) => findDictationProfile(profiles, id));
  const sends =
    resolved.cleanupEnabled !== false && useConfigStore.getState().config?.cleanupEnabled !== false;
  return sends &&
    isOfflineProfile(resolved) &&
    isDefaultProfileCleanupPrompt(resolved.cleanupOptions.prompt)
    ? OFFLINE_CLEANUP_PROMPT
    : undefined;
}

// Required lazily: the auth store loads the auth client, which routing doesn't otherwise need.
function currentCloudAccess(): CloudAccess {
  const { useAuthStore } = require('@/store/useAuthStore') as typeof import('@/store/useAuthStore');
  return cloudAccessFor(useAuthStore.getState().user);
}

export function getTranscriptionProvider(scope: InferenceScope): TranscriptionProvider {
  const { activeMode } = useProcessingModeStore.getState();
  // Local Mode keeps dictation on this iPhone. Uploads run what is saved for them, or with nothing
  // saved or Cloud held automatically, OpenWhispr Cloud when there is a session (workflowSelection).
  if (activeMode === 'private' && scope !== 'upload') return 'local';
  const selection =
    activeMode === 'private'
      ? workflowSelection(
          useConfigStore.getState().config,
          'upload',
          activeMode,
          currentCloudAccess(),
        )
      : getInferenceSelection(scope);
  if (selection?.mode === 'providers') return 'byok';
  if (selection?.mode === 'local') return 'local';
  // Bring Your Own Key mode without a dictation choice must refuse (see
  // snapshotTranscriptionJob), never quietly send the audio to Cloud. Uploads
  // without their own choice still follow Cloud.
  if (!selection && scope === 'dictation' && activeMode === 'providers') return 'byok';
  return 'cloud';
}

// Route refusals are configuration problems; retrying the request cannot fix them.
function routeRefusal(message: string, code?: RouteErrorCode | 'SELECTION_REQUIRED'): Error {
  return Object.assign(new Error(message), { retryable: false, code });
}

export async function resolveMobileProviderRoute(
  scope: InferenceScope,
  snapshot?: InferenceSelection,
  privateContent = false,
  allowRemoteContent = false,
): Promise<ProviderRoute> {
  const configuredSelection = snapshot ?? getInferenceSelection(scope);
  const selection = configuredSelection ? { ...configuredSelection } : undefined;
  if (!selection || selection.mode !== 'providers') {
    throw routeRefusal(
      'Choose a provider and model in AI Models before using your own key.',
      'SELECTION_REQUIRED',
    );
  }
  // Load policy only when direct provider execution is actually requested.
  const { getProviderPolicy } =
    require('@/services/providers/ProviderPolicy') as typeof import('@/services/providers/ProviderPolicy');
  const policy = await getProviderPolicy();
  const result = resolveMobileInferenceRoute({
    scope,
    selection,
    privateContent:
      !allowRemoteContent &&
      (privateContent || useProcessingModeStore.getState().activeMode === 'private'),
    policy,
  });
  if (!result.ok) {
    const messages: Record<RouteErrorCode, string> = {
      PRIVATE_CONTENT: 'Private content cannot be sent to a provider without your confirmation.',
      POLICY_UNRESOLVED: 'Organization policy is unavailable. Try again when connected.',
      POLICY_BLOCKED: 'Your organization does not allow this provider or mode.',
      PROVIDER_UNSUPPORTED: 'This provider does not support the selected workflow.',
      MODEL_UNSUPPORTED: 'Select a supported model for this provider.',
      MODEL_REQUIRED: 'Select a model in AI Models.',
      CREDENTIAL_REQUIRED: 'Add your provider credentials in AI Models.',
      ENDPOINT_INVALID: 'Use HTTPS or a private-network HTTP endpoint.',
    };
    throw routeRefusal(messages[result.code], result.code);
  }
  if (result.route.mode !== 'providers') throw routeRefusal('A provider route is required.');
  return result.route;
}

export type TranscriptionJobRoute = Pick<
  TranscriptionRequest,
  'provider' | 'inferenceRoute' | 'profile' | 'localModel' | 'cleanupEnabled'
> &
  TextInferenceSnapshot;

type TextScope = 'cleanup' | 'agent';

// Dictation and uploads take only the cleanup route. A keyboard recording also takes the voice
// assistant's, since the same snapshot serves a wand job.
export function snapshotTextInference(
  provider: TranscriptionProvider,
  scopes: readonly TextScope[] = ['cleanup'],
): TextInferenceSnapshot {
  const result: TextInferenceSnapshot = {};
  const { activeMode } = useProcessingModeStore.getState();
  const cloudAccess = provider === 'local' ? currentCloudAccess() : 'none';
  for (const scope of scopes) {
    const routeKey = scope === 'cleanup' ? 'cleanupRoute' : 'agentRoute';
    const errorKey = scope === 'cleanup' ? 'cleanupUnavailable' : 'agentUnavailable';
    const selection = getInferenceSelection(scope);
    // A transcript made on this iPhone leaves it for cleanup only for the mode saved for cleanup,
    // or in Local Mode with nothing saved, for OpenWhispr Cloud when the account can
    // (unsetSelection). Cloud cleaning it is a separate pass that needs a signed-in account, so
    // without one it stays here (cloudCleanupNeedsAccount).
    const localCleanup =
      scope === 'cleanup' && !selection && activeMode === 'private'
        ? unsetSelection('cleanup', activeMode, cloudAccess)
        : selection;
    const cleanupMode = localCleanup?.mode ?? 'local';
    // The voice assistant runs its own selection, wherever the spoken instruction was transcribed.
    if (
      provider === 'local' &&
      scope === 'cleanup' &&
      (cleanupMode === 'local' || (cleanupMode === 'openwhispr' && cloudAccess !== 'account'))
    ) {
      result[routeKey] = {
        mode: 'local',
        scope,
        ...(selection?.mode === 'local' && isLocalCleanupOptionKey(selection.modelId)
          ? { modelId: selection.modelId }
          : {}),
      };
    } else if (!selection && provider === 'byok') {
      result[errorKey] =
        `Choose ${scope === 'agent' ? 'a voice assistant' : 'a cleanup'} provider in AI Models. Your raw transcript is saved.`;
    } else if (selection?.mode === 'providers') {
      const resolved = resolveMobileInferenceRoute({
        scope,
        selection,
        policy: { status: 'unmanaged' },
      });
      if (resolved.ok) result[routeKey] = { ...resolved.route };
      else
        result[errorKey] =
          `Complete ${scope} provider setup in AI Models. Your raw transcript is saved.`;
    } else {
      result[routeKey] = {
        mode: selection?.mode ?? 'openwhispr',
        scope,
        ...(scope === 'cleanup' &&
        selection?.mode === 'local' &&
        isLocalCleanupOptionKey(selection.modelId)
          ? { modelId: selection.modelId }
          : {}),
      };
    }
  }
  return result;
}

export function snapshotTranscriptionJob(
  scope: 'dictation' | 'upload',
  textScopes?: readonly TextScope[],
): TranscriptionJobRoute {
  const provider = getTranscriptionProvider(scope);
  const job: TranscriptionJobRoute = { provider, ...snapshotTextInference(provider, textScopes) };
  if (provider === 'byok') {
    const selection = getInferenceSelection(scope);
    if (!selection)
      throw routeRefusal('Choose a transcription provider in AI Models.', 'SELECTION_REQUIRED');
    const result = resolveMobileInferenceRoute({
      scope,
      selection,
      privateContent: false,
      policy: { status: 'unmanaged' },
    });
    if (!result.ok || result.route.mode !== 'providers')
      throw new Error('Complete provider setup in AI Models.');
    job.inferenceRoute = { ...result.route };
  }
  return job;
}

// The route an app dictation takes under the active profile, or undefined when there is none and
// today's settings apply. Local Mode keeps its guarantee that dictation stays on this iPhone, so
// no profile can send a take off it. A stage the profile leaves to settings (Custom) keeps
// following AI Models.
export function snapshotProfileJob(cleanup: boolean): TranscriptionJobRoute | undefined {
  const profile = getActiveDictationProfile(useConfigStore.getState().config?.dictationProfiles);
  if (!profile || useProcessingModeStore.getState().activeMode === 'private') return undefined;
  return snapshotNamedProfileJob(profile, cleanup);
}

/** The job snapshot for one named profile. */
export function snapshotNamedProfileJob(
  profile: DictationProfile,
  cleanup: boolean,
): TranscriptionJobRoute | undefined {
  const resolved = resolveDictationProfile(profile, (id) =>
    findDictationProfile(useConfigStore.getState().config?.dictationProfiles, id),
  );
  if (
    !resolved.dictation &&
    !resolved.cleanup &&
    !resolved.cleanupOptions.prompt &&
    !resolved.speechOptions?.customJson &&
    resolved.cleanupEnabled !== false
  ) {
    return undefined;
  }
  const speech = resolved.dictation;
  // Only a stage the profile leaves to settings reads AI Models, so a profile that names its own
  // speech never fails on an unrelated dictation selection.
  const base = speech ? undefined : snapshotTranscriptionJob('dictation', []);
  const provider: TranscriptionProvider =
    speech?.mode === 'providers' ? 'byok' : speech?.mode === 'local' ? 'local' : base!.provider;
  let inferenceRoute = base?.inferenceRoute;
  if (speech?.mode === 'providers') {
    const route = resolveMobileInferenceRoute({
      scope: 'dictation',
      selection: speech,
      privateContent: false,
      policy: { status: 'unmanaged' },
    });
    if (!route.ok) throw new Error('Complete provider setup in AI Models.');
    inferenceRoute = route.route.mode === 'providers' ? { ...route.route } : undefined;
  } else if (speech) {
    inferenceRoute = undefined;
  }
  const text: TextInferenceSnapshot = {};
  const cleanupSelection = resolved.cleanup;
  if (cleanupSelection?.mode === 'providers') {
    const route = resolveMobileInferenceRoute({
      scope: 'cleanup',
      selection: cleanupSelection,
      privateContent: false,
      policy: { status: 'unmanaged' },
    });
    if (route.ok) text.cleanupRoute = { ...route.route };
    else
      text.cleanupUnavailable =
        'Complete cleanup provider setup in AI Models. Your raw transcript is saved.';
  } else if (cleanupSelection?.mode === 'local') {
    text.cleanupRoute = {
      mode: 'local',
      scope: 'cleanup',
      ...(isLocalCleanupOptionKey(cleanupSelection.modelId)
        ? { modelId: cleanupSelection.modelId }
        : {}),
    };
  } else {
    Object.assign(text, snapshotTextInference(provider));
  }
  const off = !cleanup || resolved.cleanupEnabled === false;
  return {
    provider,
    ...(inferenceRoute ? { inferenceRoute } : {}),
    ...text,
    ...(off ? { cleanupUnavailable: 'Cleanup is off for this recording.' } : {}),
    ...(resolved.localModel ? { localModel: resolved.localModel } : {}),
    ...(off ? { cleanupEnabled: false } : {}),
    profile: resolved,
  };
}
