// The index of kept recordings is empty and readable; an unreadable one keeps nothing.
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: { loadKeptTakeAudio: () => [], saveKeptTakeAudio: jest.fn() },
}));
jest.mock('@/lib/authClient', () => ({ getCachedSession: () => null }));
jest.mock('@/lib/keyboardInferenceRoute', () => ({
  snapshotKeyboardInferenceRoute: jest.fn(),
  decodeKeyboardInferenceRoute: (route: unknown) => route,
  readKeyboardInferenceRoute: jest.fn(() => ({ provider: 'cloud' })),
  readKeyboardProviderResult: jest.fn(),
  clearKeyboardProviderRecovery: jest.fn(),
}));
jest.mock('@/lib/inferenceRouting', () => ({
  snapshotTranscriptionJob: () => ({ provider: 'cloud' }),
  getPickedLocalModel: () => undefined,
}));
import { Linking } from 'react-native';
import { act, renderHook, waitFor } from '@testing-library/react-native';

type RecordingStoppedEvent = {
  fileUri: string;
  fileName: string;
  mimeType: string;
  recordingFormat: string;
  jobId: string;
  fileSizeBytes: number;
  recordingDurationMs: number;
};

const mockHandoffStoreState = {
  isActive: false,
  setActive: jest.fn(),
  setCheckingInitialUrl: jest.fn(),
  setNoSpeechDetected: jest.fn(),
  setTranscribing: jest.fn(),
  setReturnState: jest.fn(),
  reset: jest.fn(),
};
const mockSubscription = { remove: jest.fn() };
const mockMarkRecoveryDeepLink = jest.fn();
const mockAddTranscript = jest.fn();
const mockSaveTakeWinner = jest.fn();
const mockReleaseWinnerAudio = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/releaseWinnerAudio', () => ({
  releaseWinnerAudio: (...args: unknown[]) => mockReleaseWinnerAudio(...args),
}));
const mockAddFailedTranscript = jest.fn();
const mockCleanupTranscript = jest.fn();
const mockTranscribeAndCleanup = jest.fn();
const mockTranscribe = jest.fn();
const mockRetainTranscriptAudio = jest.fn();
const mockAnalyzeSpeechActivity = jest.fn();
let mockRecordingStoppedListener: ((event: RecordingStoppedEvent) => Promise<void>) | undefined;
let mockBackgroundStartedListener: (() => void) | undefined;

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    getItem: jest.fn(() => null),
    takeAuthority: {
      createKeyboardCapture: jest.fn(),
      bindContext: jest.fn(),
      retainAudio: jest.fn(),
      readContext: jest.fn(),
      listBlocked: jest.fn(() => []),
      bindProvider: jest.fn(),
      classifyCloud: jest.fn(),
      classifyProvider: jest.fn(),
      recordVerdict: jest.fn(),
      recordRecoveredSuccess: jest.fn(),
      readWinner: jest.fn(),
      stageKeyboardDelivery: jest.fn(),
      copyInitial: jest.fn(),
      cancel: jest.fn(),
    },
    setItem: jest.fn(),
    removeItem: jest.fn(),
    setKeyboardStatus: jest.fn(),
    markKeyboardTiming: jest.fn(),
    endProcessingTask: jest.fn(),
    startNativeRecording: jest.fn(() => true),
    returnToPreviousApp: jest.fn(),
    stopNativeRecording: jest.fn(),
    markHotkeyJsReady: jest.fn(),
  },
  APP_GROUP_KEYS: {
    KEYBOARD_RECORDING_JOB_ID: 'keyboard_recording_job_id',
    KEYBOARD_RECORDING_FORMAT: 'keyboard_recording_format',
    KEYBOARD_HANDOFF_INTENT_AT_MS: 'keyboard_handoff_intent_at_ms',
    KEYBOARD_PENDING_TRANSCRIPT: 'keyboard_pending_transcript',
    KEYBOARD_PENDING_TRANSCRIPT_JOB_ID: 'keyboard_pending_transcript_job_id',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT: 'keyboard_orphaned_raw_transcript',
    KEYBOARD_ORPHANED_RAW_TRANSCRIPT_JOB_ID: 'keyboard_orphaned_raw_transcript_job_id',
    KEYBOARD_ORPHANED_TRANSCRIPT_CLEANED_JOB_ID: 'keyboard_orphaned_transcript_cleaned_job_id',
    KEYBOARD_TRANSCRIPTION_ERROR: 'keyboard_transcription_error',
    KEYBOARD_CANCEL_REQUESTED: 'keyboard_cancel_requested',
    KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED: 'keyboard_compressed_audio_unsupported',
    KEYBOARD_COMPRESSED_AUDIO_UNSUPPORTED_AT_MS: 'keyboard_compressed_audio_unsupported_at_ms',
    HOTKEY_JS_READY_AT_MS: 'hotkey_js_ready_at_ms',
  },
  addRecordingStoppedListener: (listener: (event: RecordingStoppedEvent) => Promise<void>) => {
    mockRecordingStoppedListener = listener;
    return mockSubscription;
  },
  addRecordingErrorListener: () => mockSubscription,
  addBackgroundRecordingStartedListener: (listener: () => void) => {
    mockBackgroundStartedListener = listener;
    return mockSubscription;
  },
  addKeyboardStatusChangedListener: () => mockSubscription,
  addAgentActionListener: () => mockSubscription,
}));
jest.mock('../../../modules/live-activity/src', () => ({
  LiveActivity: { setDictationMode: jest.fn(), startSession: jest.fn() },
}));
jest.mock('@/store/useHandoffStore', () => ({
  useHandoffStore: { getState: () => mockHandoffStoreState },
}));
jest.mock('@/store/useKeyboardRecoveryStore', () => ({
  useKeyboardRecoveryStore: {
    getState: () => ({ markRecoveryDeepLink: mockMarkRecoveryDeepLink }),
  },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));
jest.mock('@/store/useTranscriptStore', () => ({
  useTranscriptStore: {
    getState: () => ({
      addTranscript: mockAddTranscript,
      saveTakeWinner: mockSaveTakeWinner,
      addFailedTranscript: mockAddFailedTranscript,
      transcripts: [],
      load: jest.fn(),
    }),
  },
}));
const mockAuthState = { isInitialized: true };
const mockAuthListeners = new Set<(state: typeof mockAuthState) => void>();
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => mockAuthState,
    subscribe: (listener: (state: typeof mockAuthState) => void) => {
      mockAuthListeners.add(listener);
      return () => mockAuthListeners.delete(listener);
    },
  },
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ snippets: [] }) },
}));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  TranscriptionService: {
    prepareLocal: jest.fn(() => Promise.resolve()),
    transcribe: (...args: unknown[]) => mockTranscribe(...args),
  },
  isLocalModelMissingError: () => false,
}));
jest.mock('@/services/agent/AgentComposerService', () => ({
  generateForJob: jest.fn(),
  handleAgentAction: jest.fn(),
}));
jest.mock('@/lib/cleanupTranscript', () => ({
  cleanupTranscript: (...args: unknown[]) => mockCleanupTranscript(...args),
}));
jest.mock('@/lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: (...args: unknown[]) => mockTranscribeAndCleanup(...args),
}));
jest.mock('@/lib/keyboardToneSync', () => ({
  snapshotKeyboardTone: jest.fn(() => 'default'),
  readKeyboardToneSnapshot: jest.fn(() => null),
  snapshotKeyboardStyleRule: jest.fn(() => null),
  readKeyboardStyleRuleSnapshot: jest.fn(() => null),
}));
// The translation sync reads the dictionary store through the direct-dictation inputs, which
// opens the notes database; translateTranscript pulls in the router through accountAccess.
jest.mock('@/lib/keyboardTranslationSync', () => ({
  snapshotKeyboardTranslation: jest.fn(() => null),
  readKeyboardTranslationSnapshot: jest.fn(() => null),
}));
jest.mock('@/lib/translateTranscript', () => ({
  translateTranscript: jest.fn(async (text: string) => ({ text, translated: false })),
}));
jest.mock('@/lib/keyboardAgentSync', () => ({
  snapshotKeyboardAgentRequest: jest.fn(() => null),
  readKeyboardAgentJob: jest.fn(() => null),
  clearKeyboardAgentJob: jest.fn(),
  consumeKeyboardAgentAction: jest.fn(() => null),
}));
jest.mock('@/lib/snippets', () => ({ expandSnippets: (text: string) => text }));
jest.mock('@/lib/speechActivity', () => ({
  analyzeSpeechActivity: (...args: unknown[]) => mockAnalyzeSpeechActivity(...args),
  serializeSpeechActivityMetrics: jest.fn(() => ({})),
}));
jest.mock('@/lib/transcriptionLanguage', () => ({
  getPreferredTranscriptionLanguage: () => 'en',
}));
jest.mock('@/lib/transcriptionErrors', () => ({
  toFriendlyTranscriptionErrorMessage: (error: unknown) => String(error),
}));
jest.mock('@/lib/transcriptAudio', () => ({
  deleteManagedTranscriptAudio: jest.fn(async () => undefined),
  extensionForAudio: jest.requireActual('@/lib/transcriptAudio').extensionForAudio,
  retainTranscriptAudio: (...args: unknown[]) => mockRetainTranscriptAudio(...args),
}));
jest.mock('@/lib/permissions', () => ({ isNoSpeechError: () => false }));
jest.mock('expo-application', () => ({ applicationId: 'com.gizmolabs.openwhispr' }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
let mockProductEvents: ReturnType<typeof createProductEventsCaptureRig>;
jest.mock('@/lib/productEvents', () => ({
  ...jest.requireActual('@/lib/productEvents'),
  captureDictationContext: () => mockProductEvents.events.captureDictationContext(),
  recordDictationCompleted: jest.fn(
    (dictation: Parameters<typeof recordDictationCompleted>[0]): void => {
      mockProductEvents.pending.push(mockProductEvents.events.recordDictationCompleted(dictation));
    },
  ),
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, value: string): Promise<string> =>
    jest.requireActual('node:crypto').createHash('sha256').update(value).digest('hex'),
  randomUUID: jest.requireActual('node:crypto').randomUUID,
}));

import { AppGroupStorage } from '../../../modules/app-group-storage/src';
import {
  readKeyboardProviderResult,
  readKeyboardInferenceRoute,
  clearKeyboardProviderRecovery,
  snapshotKeyboardInferenceRoute,
} from '@/lib/keyboardInferenceRoute';
import { readKeyboardAgentJob, snapshotKeyboardAgentRequest } from '@/lib/keyboardAgentSync';
import { withActiveProviderJob } from '@/lib/providerJobActivity';
import { recordDictationCompleted } from '@/lib/productEvents';
import { readKeyboardTranslationSnapshot } from '@/lib/keyboardTranslationSync';
import { readKeyboardToneSnapshot } from '@/lib/keyboardToneSync';
import { translateTranscript } from '@/lib/translateTranscript';
import { useKeyboardHandoff } from '../useKeyboardHandoff';
import {
  CAPTURE_ACCOUNT,
  NEXT_ACCOUNT,
  createProductEventsCaptureRig,
} from './helpers/productEventsCaptureRig';

const storage = AppGroupStorage as unknown as {
  getItem: jest.Mock;
  takeAuthority: {
    createKeyboardCapture: jest.Mock;
    bindContext: jest.Mock;
    retainAudio: jest.Mock;
    readContext: jest.Mock;
    listBlocked: jest.Mock;
    bindProvider: jest.Mock;
    classifyCloud: jest.Mock;
    classifyProvider: jest.Mock;
    recordVerdict: jest.Mock;
    recordRecoveredSuccess: jest.Mock;
    readWinner: jest.Mock;
    stageKeyboardDelivery: jest.Mock;
    copyInitial: jest.Mock;
    cancel: jest.Mock;
  };
  setItem: jest.Mock;
  removeItem: jest.Mock;
  setKeyboardStatus: jest.Mock;
  startNativeRecording: jest.Mock;
  stopNativeRecording: jest.Mock;
  returnToPreviousApp: jest.Mock;
  markHotkeyJsReady: jest.Mock;
};

function mountWithInitialUrl(url: string) {
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(url);
  jest.spyOn(Linking, 'addEventListener').mockReturnValue(mockSubscription as never);
  return renderHook(() => useKeyboardHandoff());
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockProductEvents = createProductEventsCaptureRig();
  mockAddTranscript.mockResolvedValue(undefined);
  jest.clearAllMocks();
  // clearAllMocks keeps mockReturnValue overrides; reset the ones tests override.
  (readKeyboardProviderResult as jest.Mock).mockReset();
  (readKeyboardInferenceRoute as jest.Mock).mockImplementation(() => ({ provider: 'cloud' }));
  (snapshotKeyboardInferenceRoute as jest.Mock).mockImplementation(() => ({ provider: 'cloud' }));
  (readKeyboardAgentJob as jest.Mock).mockReturnValue(null);
  storage.getItem.mockReturnValue(null);
  storage.setItem.mockReset().mockReturnValue(true);
  storage.takeAuthority.createKeyboardCapture.mockReset().mockImplementation((jobId: string) => {
    storage.setItem('keyboard_recording_job_id', jobId);
    return 1;
  });
  const winners = new Map<string, string>();
  const acknowledged = new Set<string>();
  storage.takeAuthority.bindProvider.mockReset();
  storage.takeAuthority.recordVerdict.mockReset().mockImplementation((id, _ordinal, verdict) => {
    winners.set(id, verdict.payload);
    return 0;
  });
  storage.takeAuthority.recordRecoveredSuccess
    .mockReset()
    .mockImplementation((id, _ordinal, _transfers, payload) => {
      winners.set(id, payload);
      return 0;
    });
  storage.takeAuthority.readWinner.mockReset().mockImplementation((id) =>
    winners.has(id)
      ? {
          ordinal: 0,
          version: 'winner-1',
          silent: false,
          historyAcknowledged: acknowledged.has(id),
          payload: winners.get(id),
        }
      : null,
  );
  storage.takeAuthority.stageKeyboardDelivery.mockReset().mockImplementation((id) => {
    storage.setItem('keyboard_guarded_delivery', winners.get(id));
  });
  storage.takeAuthority.copyInitial.mockReset().mockResolvedValue(undefined);
  mockSaveTakeWinner.mockReset().mockImplementation(async (id: string) => {
    acknowledged.add(id);
    return true;
  });
  const contexts = new Map<string, string>();
  storage.takeAuthority.bindContext
    .mockReset()
    .mockImplementation((id: string, context: string) => contexts.set(id, context));
  storage.takeAuthority.readContext
    .mockReset()
    .mockImplementation((id: string) => contexts.get(id) ?? null);
  storage.startNativeRecording.mockReturnValue(true);
  storage.returnToPreviousApp.mockResolvedValue({ status: 'opened', hostName: 'Slack' });
  mockCleanupTranscript.mockResolvedValue('clean transcript');
  mockTranscribeAndCleanup.mockResolvedValue({
    text: 'clean transcript',
    originalText: 'raw transcript',
    transcription: {
      text: 'raw transcript',
      duration: 1,
      provider: 'cloud',
      guardedTransferIds: ['transfer-1'],
    },
  });
  mockRetainTranscriptAudio.mockResolvedValue('file://retained.m4a');
  storage.takeAuthority.retainAudio.mockResolvedValue('file://retained.m4a');
  mockAnalyzeSpeechActivity.mockResolvedValue(null);
  mockRecordingStoppedListener = undefined;
  mockAuthState.isInitialized = true;
  mockAuthListeners.clear();
});

afterEach(async (): Promise<void> => {
  await mockProductEvents.settle();
  jest.restoreAllMocks();
});

describe('useKeyboardHandoff — keyboard-full-access route', () => {
  // The recovery deep link belongs to expo-router. It reaches this hook like any
  // other openwhispr:// URL, and must fall straight through: a keyboard with no
  // Full Access has nothing to record with.
  it('starts no recording and writes no handoff state', async () => {
    mountWithInitialUrl('openwhispr://keyboard-full-access?source=keyboard');

    await waitFor(() => expect(mockHandoffStoreState.setCheckingInitialUrl).toHaveBeenCalled());

    expect(storage.startNativeRecording).not.toHaveBeenCalled();
    expect(storage.setKeyboardStatus).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(mockHandoffStoreState.setActive).not.toHaveBeenCalled();
  });

  // The one side effect this route does own: record the link so the post-auth
  // effect can route there if AuthScreen was rendered when the link arrived.
  it('stamps the recovery store for post-auth routing', async () => {
    mountWithInitialUrl('openwhispr://keyboard-full-access?source=keyboard');

    await waitFor(() => expect(mockMarkRecoveryDeepLink).toHaveBeenCalled());
  });

  // Control: the same harness on the dictation route does start a job, so the
  // assertions above are about the route and not about broken mocks.
  it('still starts a recording for the dictation route', async () => {
    mountWithInitialUrl('openwhispr://keyboard-dictation?source=keyboard');

    await waitFor(() => expect(storage.startNativeRecording).toHaveBeenCalled());
    expect(storage.setKeyboardStatus).toHaveBeenCalledWith('recording', null);
    expect(mockMarkRecoveryDeepLink).not.toHaveBeenCalled();
  });
});

describe('useKeyboardHandoff — keyboard-settings route', () => {
  // Keyboard Settings… opens the Keyboard screen through expo-router; the hook
  // ignores the URL and starts no recording or handoff state.
  it('ignores keyboard-settings and starts no recording', async () => {
    mountWithInitialUrl('openwhispr://keyboard-settings');

    await waitFor(() => expect(mockHandoffStoreState.setCheckingInitialUrl).toHaveBeenCalled());
    expect(storage.startNativeRecording).not.toHaveBeenCalled();
    expect(storage.setKeyboardStatus).not.toHaveBeenCalled();
    expect(mockHandoffStoreState.setActive).not.toHaveBeenCalled();
    expect(mockMarkRecoveryDeepLink).not.toHaveBeenCalled();
  });
});

describe('useKeyboardHandoff — orphaned keyboard transcript', () => {
  it('guards the legacy History save against a later Clear', async () => {
    let cleared = false;
    storage.takeAuthority.listBlocked.mockImplementation(() => (cleared ? ['100-job'] : []));
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id' || key === 'keyboard_recording_job_id')
        return '100-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalled());
    const guard = mockAddTranscript.mock.calls[0][1];
    expect(guard()).toBe(true);
    cleared = true;
    expect(guard()).toBe(false);
    storage.takeAuthority.listBlocked.mockImplementation(() => []);
  });

  it('does not clean or import an orphan covered by Clear', async () => {
    storage.takeAuthority.listBlocked.mockImplementationOnce(() => ['100-job']);
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id' || key === 'keyboard_recording_job_id')
        return '100-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() =>
      expect(storage.takeAuthority.listBlocked).toHaveBeenCalledWith(['100-job']),
    );
    expect(mockCleanupTranscript).not.toHaveBeenCalled();
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });

  it('keeps an orphan when Clear lands during cleanup', async () => {
    const cleanup = deferred<string>();
    let cleared = false;
    storage.takeAuthority.listBlocked.mockImplementation(() => (cleared ? ['100-job'] : []));
    mockCleanupTranscript.mockReturnValueOnce(cleanup.promise);
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id' || key === 'keyboard_recording_job_id')
        return '100-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockCleanupTranscript).toHaveBeenCalled());
    cleared = true;
    await act(async () => {
      cleanup.resolve('clean transcript');
      await cleanup.promise;
    });
    expect(mockAddTranscript).not.toHaveBeenCalled();
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalledWith('100-job');
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
    storage.takeAuthority.listBlocked.mockImplementation(() => []);
  });
  it('keeps a legacy orphan without its own identity instead of assigning the current take', async () => {
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_recording_job_id') return '200-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() =>
      expect(storage.getItem).toHaveBeenCalledWith('keyboard_orphaned_raw_transcript_job_id'),
    );
    expect(mockCleanupTranscript).not.toHaveBeenCalled();
    expect(mockAddTranscript).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
  });
  it('does not replay a legacy orphan into the keyboard or clipboard', async () => {
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      if (key === 'keyboard_pending_transcript') return 'raw transcript';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalled());
    expect(storage.setItem).not.toHaveBeenCalledWith(
      'keyboard_pending_transcript',
      expect.anything(),
    );
    expect(jest.requireMock('expo-clipboard').setStringAsync).not.toHaveBeenCalled();
  });

  it('keeps a recovered Raw take uncleaned', async () => {
    (readKeyboardToneSnapshot as jest.Mock).mockReturnValueOnce('raw');
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalled());
    expect(mockCleanupTranscript).not.toHaveBeenCalled();
    expect(mockAddTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'raw transcript',
        originalText: 'raw transcript',
      }),
      expect.any(Function),
    );
  });

  it('persists recovered history with the keyboard request context', async () => {
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalled());
    expect(mockAddTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'clean transcript',
        originalText: 'raw transcript',
        provider: 'cloud',
        requestContext: 'keyboard',
      }),
      expect.any(Function),
    );
  });

  it('does not persist history when cancellation arrives during cleanup', async () => {
    const cleanup = deferred<string>();
    let cancelRequested = false;
    mockCleanupTranscript.mockReturnValueOnce(cleanup.promise);
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      if (key === 'keyboard_cancel_requested' && cancelRequested) return '1';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockCleanupTranscript).toHaveBeenCalled());

    cancelRequested = true;
    cleanup.resolve('clean transcript');
    await cleanup.promise;
    await waitFor(() =>
      expect(storage.removeItem).toHaveBeenCalledWith('keyboard_orphaned_raw_transcript'),
    );

    expect(mockAddTranscript).not.toHaveBeenCalled();
  });

  it('keeps a newer job orphan slot when an older orphan cleanup goes stale', async () => {
    const cleanup = deferred<string>();
    let newerJobStarted = false;
    mockCleanupTranscript.mockReturnValueOnce(cleanup.promise);
    storage.getItem.mockImplementation((key: string) => {
      const jobId = newerJobStarted ? '200-job' : '100-job';
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return jobId;
      if (key === 'keyboard_recording_job_id') return jobId;
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockCleanupTranscript).toHaveBeenCalled());

    newerJobStarted = true;
    await act(async () => {
      cleanup.resolve('clean transcript');
      await cleanup.promise;
    });

    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalledWith('100-job');
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript_job_id');
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });

  it('uses the per-job route snapshot to clean a Cloud orphan', async () => {
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    });
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });
    mockCleanupTranscript.mockResolvedValue('Cleaned transcript.');

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() => expect(mockCleanupTranscript).toHaveBeenCalled());
    expect(readKeyboardInferenceRoute).toHaveBeenCalledWith('100-job');
    await waitFor(() =>
      expect(mockAddTranscript).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Cleaned transcript.', cleanupWarning: undefined }),
        expect.any(Function),
      ),
    );
  });

  it('waits for sign-in state before cleaning a Cloud orphan at launch', async () => {
    mockAuthState.isInitialized = false;
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockHandoffStoreState.setCheckingInitialUrl).toHaveBeenCalled());
    await act(async () => undefined);
    expect(mockCleanupTranscript).not.toHaveBeenCalled();

    mockAuthState.isInitialized = true;
    act(() => mockAuthListeners.forEach((listener) => listener(mockAuthState)));
    await waitFor(() => expect(mockCleanupTranscript).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalledTimes(1));
  });

  it('keeps a legacy orphan for migration when a newer take is current', async () => {
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '200-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() =>
      expect(storage.getItem).toHaveBeenCalledWith('keyboard_orphaned_raw_transcript_job_id'),
    );
    expect(mockCleanupTranscript).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript');
    expect(storage.removeItem).not.toHaveBeenCalledWith('keyboard_orphaned_raw_transcript_job_id');
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalledWith('100-job');
  });
});

describe('useKeyboardHandoff — cancelled keyboard transcription', () => {
  it('does not persist a completion when cancellation is requested', async () => {
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_cancel_requested') return '1';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');

    await act(async () => {
      await mockRecordingStoppedListener?.({
        fileUri: 'file://recording.m4a',
        fileName: 'recording.m4a',
        mimeType: 'audio/m4a',
        recordingFormat: 'm4a',
        jobId: '100-job',
        fileSizeBytes: 100,
        recordingDurationMs: 1000,
      });
    });

    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });
});

describe('provider upload recovery', () => {
  it('does not restore an interrupted provider recording after Clear', async () => {
    storage.takeAuthority.listBlocked.mockReturnValueOnce(['recovered-job']);
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_recording_job_id') return 'recovered-job';
      if (key === 'keyboard_upload_audio.recovered-job') return 'file://saved.m4a';
      return null;
    });
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() =>
      expect(storage.takeAuthority.listBlocked).toHaveBeenCalledWith(['recovered-job']),
    );
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalledWith('recovered-job');
  });
  it('saves native raw text and original provider route before clearing durable recovery', async () => {
    const route = {
      provider: 'byok',
      inferenceRoute: {
        mode: 'providers',
        scope: 'dictation',
        providerId: 'groq',
        modelId: 'whisper-large-v3-turbo',
        endpoint: 'https://api.groq.com/openai/v1',
      },
      cleanupUnavailable: 'Cleanup unavailable',
    };
    (readKeyboardProviderResult as jest.Mock).mockReturnValueOnce({
      text: 'provider raw words',
      route,
    });
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id'
        ? 'recovered-job'
        : key === 'keyboard_upload_audio.recovered-job'
          ? 'file://saved.m4a'
          : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockAddTranscript).toHaveBeenCalled());
    expect(mockAddTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'recovered-job',
        originalText: 'provider raw words',
        provider: 'byok',
        inferenceRoute: route.inferenceRoute,
        audioUrl: 'file://saved.m4a',
      }),
      expect.any(Function),
    );
    expect(mockCleanupTranscript).toHaveBeenCalledWith(
      'provider raw words',
      expect.objectContaining({ requireProvider: true, cleanupUnavailable: 'Cleanup unavailable' }),
    );
    expect(clearKeyboardProviderRecovery).toHaveBeenCalledWith('recovered-job');
  });
  it('retains provider result metadata if durable history saving fails', async () => {
    (readKeyboardProviderResult as jest.Mock).mockReturnValueOnce({
      text: 'provider raw words',
      route: { provider: 'byok' },
    });
    mockAddTranscript.mockRejectedValueOnce(new Error('storage failed'));
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? 'recovered-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() =>
      expect(storage.setKeyboardStatus).toHaveBeenCalledWith('error', 'storage failed'),
    );
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalled();
  });
  it('saves an interrupted upload as retryable using its original route', async () => {
    const route = {
      provider: 'byok',
      inferenceRoute: { mode: 'providers', scope: 'dictation', providerId: 'groq' },
    };
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValueOnce(route);
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id'
        ? 'interrupted-job'
        : key === 'keyboard_upload_audio.interrupted-job'
          ? 'file://original.m4a'
          : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockAddFailedTranscript).toHaveBeenCalled());
    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'interrupted-job', audioUrl: 'file://original.m4a', ...route }),
      expect.objectContaining({ mayWrite: expect.any(Function) }),
    );
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });
});

it('discards interrupted provider data when keyboard cancellation rejects transcription', async () => {
  let cancelled = false;
  storage.getItem.mockImplementation((key: string) => {
    if (key === 'keyboard_recording_job_id') return '100-job';
    if (key === 'keyboard_cancel_requested' && cancelled) return '1';
    return null;
  });
  mockTranscribeAndCleanup.mockImplementationOnce(async () => {
    cancelled = true;
    throw new Error('The provider request was cancelled.');
  });
  mountWithInitialUrl('openwhispr://ignored');
  await act(async () => {
    await mockRecordingStoppedListener?.({
      fileUri: 'file://recording.m4a',
      fileName: 'recording.m4a',
      mimeType: 'audio/m4a',
      recordingFormat: 'm4a',
      jobId: '100-job',
      fileSizeBytes: 100,
      recordingDurationMs: 1000,
    });
  });
  expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
    expect.objectContaining({ requestContext: 'keyboard', purpose: 'dictation' }),
    expect.anything(),
  );
  expect(mockAddFailedTranscript).not.toHaveBeenCalled();
  expect(mockAddTranscript).not.toHaveBeenCalled();
  expect(clearKeyboardProviderRecovery).toHaveBeenCalledWith('100-job');
});

describe('keyboard agent job', () => {
  it('keeps a provider instruction out of relaunch recovery and composes on its own route', async () => {
    const { generateForJob } = jest.requireMock('@/services/agent/AgentComposerService');
    const agentRoute = {
      mode: 'providers',
      scope: 'agent',
      providerId: 'openai',
      modelId: 'gpt-4o-mini',
      endpoint: 'https://api.openai.com/v1',
    };
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'byok', agentRoute });
    const agentJob = { jobId: '100-job', sessionId: 's', kind: 'compose' };
    (readKeyboardAgentJob as jest.Mock).mockImplementation((id: string) =>
      id === '100-job' ? agentJob : null,
    );
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribe.mockResolvedValue({ text: 'write an email to Bob', provider: 'byok' });
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.({
        fileUri: 'file://recording.m4a',
        fileName: 'recording.m4a',
        mimeType: 'audio/m4a',
        recordingFormat: 'm4a',
        jobId: '100-job',
        fileSizeBytes: 100,
        recordingDurationMs: 1000,
      });
    });
    expect(mockTranscribe).toHaveBeenCalledWith(expect.not.objectContaining({ jobId: '100-job' }));
    expect(mockTranscribe).toHaveBeenCalledWith(
      expect.objectContaining({ requestContext: 'keyboard', purpose: 'dictation' }),
    );
    expect(generateForJob).toHaveBeenCalledWith(
      agentJob,
      'write an email to Bob',
      expect.objectContaining({ agentRoute }),
    );
    expect(mockAddTranscript).not.toHaveBeenCalled();
  });
});

const stopEvent = (jobId: string): RecordingStoppedEvent => ({
  fileUri: 'file://recording.m4a',
  fileName: 'recording.m4a',
  mimeType: 'audio/m4a',
  recordingFormat: 'm4a',
  jobId,
  fileSizeBytes: 100,
  recordingDurationMs: 1000,
});

describe('provider job lifecycle', () => {
  it('leaves a provider upload still running in this process to its own job', async () => {
    let finishRunningJob!: () => void;
    const runningJob = withActiveProviderJob(
      'running-job',
      () => new Promise<void>((resolve) => (finishRunningJob = resolve)),
    );
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'byok' });
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id'
        ? 'running-job'
        : key === 'keyboard_upload_audio.running-job'
          ? 'file://running.m4a'
          : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockHandoffStoreState.setCheckingInitialUrl).toHaveBeenCalled());
    await act(async () => undefined);
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalled();
    finishRunningJob();
    await runningJob;
  });

  it('clears recovery data for a transcript superseded by a newer job', async () => {
    let activeJobId = '100-job';
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? activeJobId : null,
    );
    mockTranscribeAndCleanup.mockImplementationOnce(async () => {
      activeJobId = '200-job';
      return {
        text: 'clean transcript',
        originalText: 'raw transcript',
        transcription: { text: 'raw transcript', duration: 1, provider: 'byok' },
      };
    });
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(mockAddTranscript).not.toHaveBeenCalled();
    expect(clearKeyboardProviderRecovery).toHaveBeenCalledWith('100-job');
  });

  it('finishes a delivered dictation even when history cannot be saved', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'clean transcript',
      originalText: 'raw transcript',
      transcription: { text: 'raw transcript', duration: 1, provider: 'byok' },
    });
    mockAddTranscript.mockRejectedValueOnce(
      new Error('Transcript history is unavailable. Try again.'),
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.setItem).toHaveBeenCalledWith('keyboard_pending_transcript', 'clean transcript');
    // A kept recovery entry would run cleanup again and insert the text a second time.
    expect(clearKeyboardProviderRecovery).toHaveBeenCalledWith('100-job');
    expect(storage.setKeyboardStatus).not.toHaveBeenCalledWith('error', expect.anything());
    expect(mockAddFailedTranscript).not.toHaveBeenCalled();
  });

  it('keeps recovery when neither the keyboard nor history received the text', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.setItem.mockImplementation((key: string) => key !== 'keyboard_pending_transcript');
    mockAddTranscript.mockRejectedValueOnce(
      new Error('Transcript history is unavailable. Try again.'),
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(clearKeyboardProviderRecovery).not.toHaveBeenCalled();
  });

  it('returns to the previous app when the recording route cannot be set up', async () => {
    (snapshotKeyboardInferenceRoute as jest.Mock).mockImplementationOnce(() => {
      throw new Error('setup incomplete');
    });
    mountWithInitialUrl('openwhispr://keyboard-dictation?source=keyboard');
    await waitFor(() =>
      expect(storage.setKeyboardStatus).toHaveBeenCalledWith(
        'setup_required',
        'Complete provider setup in AI Models.',
      ),
    );
    expect(storage.returnToPreviousApp).toHaveBeenCalled();
    expect(snapshotKeyboardAgentRequest).toHaveBeenCalled();
    expect(storage.startNativeRecording).not.toHaveBeenCalled();
  });

  it('binds one capture snapshot for a warm-mic take even if its start event repeats', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '300-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockBackgroundStartedListener).toBeDefined());
    act(() => {
      mockBackgroundStartedListener?.();
      mockBackgroundStartedListener?.();
    });
    expect(storage.takeAuthority.bindContext).toHaveBeenCalledTimes(1);
    const [id, context] = storage.takeAuthority.bindContext.mock.calls[0];
    expect(id).toBe('300-job');
    expect(JSON.parse(context)).toMatchObject({
      version: 1,
      source: 'keyboard',
      route: { provider: 'cloud' },
    });
    expect(storage.stopNativeRecording).not.toHaveBeenCalled();
  });

  it('stops a warm-mic recording when its native capture context is refused', async () => {
    storage.takeAuthority.bindContext.mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '300-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockBackgroundStartedListener).toBeDefined());
    act(() => mockBackgroundStartedListener?.());
    expect(storage.takeAuthority.cancel).toHaveBeenCalledWith('300-job');
    expect(storage.stopNativeRecording).toHaveBeenCalled();
    storage.takeAuthority.listBlocked.mockReturnValueOnce(['300-job']);
    await act(async () => mockRecordingStoppedListener?.(stopEvent('300-job')));
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });

  it('stops a warm-mic recording whose route cannot be set up', async () => {
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue(undefined);
    (snapshotKeyboardInferenceRoute as jest.Mock).mockImplementationOnce(() => {
      throw new Error('setup incomplete');
    });
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '300-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await waitFor(() => expect(mockBackgroundStartedListener).toBeDefined());
    act(() => mockBackgroundStartedListener?.());
    expect(snapshotKeyboardAgentRequest).toHaveBeenCalledWith('300-job');
    expect(storage.stopNativeRecording).toHaveBeenCalled();
  });

  it.each([
    'CREDENTIAL_MISSING',
    'INVALID_CREDENTIAL',
    'PROVIDER_HTTPS_REQUIRED',
    'PROVIDER_CERTIFICATE_UNTRUSTED',
    'PROVIDER_INVALID_RECOVERY_ROUTE',
    'MODEL_REQUIRED',
  ])('asks for setup in the app instead of a retry for %s', async (code) => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      Object.assign(new Error('Fix your provider in AI Models.'), { code, retryable: false }),
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.setKeyboardStatus).toHaveBeenLastCalledWith(
      'setup_required',
      expect.any(String),
    );
    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ id: '100-job' }),
    );
  });

  it('keeps Try again for a provider outage', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      Object.assign(new Error('Provider is temporarily unavailable.'), {
        code: 'PROVIDER_UNAVAILABLE',
        retryable: true,
      }),
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.setKeyboardStatus).toHaveBeenLastCalledWith('error', expect.any(String));
  });

  it('asks for setup when a stopped recording has no route', async () => {
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue(undefined);
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.setKeyboardStatus).toHaveBeenLastCalledWith(
      'setup_required',
      'This recording could not be routed. Check AI Models, then record again.',
    );
  });

  it('refuses an agent command with no agent provider before transcribing it', async () => {
    const { generateForJob } = jest.requireMock('@/services/agent/AgentComposerService');
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'byok',
      agentUnavailable: 'The voice assistant is unavailable. Your raw transcript is saved.',
    });
    const agentJob = { jobId: '100-job', sessionId: 's', kind: 'compose' };
    (readKeyboardAgentJob as jest.Mock).mockImplementation((id: string) =>
      id === '100-job' ? agentJob : null,
    );
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(generateForJob).not.toHaveBeenCalled();
    expect(storage.setKeyboardStatus).toHaveBeenCalledWith('agent_error', 'agent_setup_required');
  });
});

describe('useKeyboardHandoff — return to the host app', () => {
  it('returns to the host after starting a recording and records the outcome', async () => {
    storage.returnToPreviousApp.mockResolvedValue({ status: 'failed', hostName: 'Slack' });
    mountWithInitialUrl('openwhispr://keyboard-dictation?source=keyboard');

    await waitFor(() =>
      expect(mockHandoffStoreState.setReturnState).toHaveBeenCalledWith('manual', 'Slack'),
    );
    expect(storage.startNativeRecording).toHaveBeenCalled();
    expect(storage.returnToPreviousApp).toHaveBeenCalledTimes(1);
  });

  it('shows the swipe screen when there is no host to return to', async () => {
    storage.returnToPreviousApp.mockResolvedValue({ status: 'no_target' });
    mountWithInitialUrl('openwhispr://keyboard-dictation?source=keyboard');

    await waitFor(() =>
      expect(mockHandoffStoreState.setReturnState).toHaveBeenCalledWith('manual', null),
    );
  });

  // The keyboard inside OpenWhispr records in place; there is nowhere to return to.
  it('never returns when the keyboard is hosted by OpenWhispr itself', async () => {
    mountWithInitialUrl(
      'openwhispr://keyboard-dictation?source=keyboard&hostBundle=com.gizmolabs.openwhispr',
    );

    await waitFor(() => expect(storage.startNativeRecording).toHaveBeenCalled());
    expect(storage.returnToPreviousApp).not.toHaveBeenCalled();
  });
});

describe('useKeyboardHandoff — hotkey readiness', () => {
  // The hotkey's cold start waits for this key before it records, so it must
  // only appear once both recording listeners exist.
  it('marks JS ready only after the recording listeners are subscribed', () => {
    mockBackgroundStartedListener = undefined;
    let listenersAtReady: [boolean, boolean] | undefined;
    // The native side stamps the process id, so a stamp left by a dead process
    // never makes a fresh launch look ready.
    storage.markHotkeyJsReady.mockImplementation(() => {
      listenersAtReady = [!!mockRecordingStoppedListener, !!mockBackgroundStartedListener];
    });

    mountWithInitialUrl('');

    expect(storage.markHotkeyJsReady).toHaveBeenCalledTimes(1);
    expect(listenersAtReady).toEqual([true, true]);
  });

  it('clears the ready key on unmount', () => {
    const { unmount } = mountWithInitialUrl('');
    unmount();
    expect(storage.removeItem).toHaveBeenCalledWith('hotkey_js_ready_at_ms');
  });
});

describe('native keyboard capture context', () => {
  it('uses the take settings after the running settings have changed', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.takeAuthority.readContext.mockReturnValue(
      JSON.stringify({
        version: 1,
        source: 'keyboard',
        route: { provider: 'cloud' },
        tone: 'raw',
        translationTarget: 'es',
        language: 'fr',
        localModel: null,
        cleanupEnabled: false,
        usageIdentity: null,
      }),
    );
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'local' });
    (readKeyboardTranslationSnapshot as jest.Mock).mockReturnValue(null);
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => mockRecordingStoppedListener?.(stopEvent('100-job')));
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'cloud',
        keyboardTone: 'raw',
        language: 'fr',
        translationTarget: 'es',
        localModel: null,
        cleanupEnabled: false,
      }),
      expect.anything(),
    );
  });

  it('settles a guarded winner before staging the keyboard delivery', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.takeAuthority.bindProvider).toHaveBeenCalledWith('100-job', 0, 'cloud');
    expect(storage.takeAuthority.retainAudio).toHaveBeenCalledWith(
      '100-job',
      'file://recording.m4a',
      'm4a',
    );
    expect(storage.takeAuthority.retainAudio.mock.invocationCallOrder[0]).toBeLessThan(
      mockTranscribeAndCleanup.mock.invocationCallOrder[0],
    );
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        guardedTake: {
          takeId: '100-job',
          attempt: 0,
          usageIdentity: { userId: 'capture-account', isAnonymous: false },
        },
      }),
      expect.anything(),
    );
    expect(storage.takeAuthority.recordRecoveredSuccess).toHaveBeenCalledWith(
      '100-job',
      0,
      ['transfer-1'],
      expect.any(String),
    );
    expect(mockSaveTakeWinner).toHaveBeenCalledWith('100-job');
    expect(storage.takeAuthority.stageKeyboardDelivery).toHaveBeenCalledWith('100-job', 'winner-1');
    expect(storage.setItem).not.toHaveBeenCalledWith(
      'keyboard_pending_transcript',
      expect.anything(),
    );
  });

  it('does not upload a guarded take when native audio retention is refused', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.takeAuthority.retainAudio.mockRejectedValueOnce(new Error('Take was cleared'));
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
    expect(storage.takeAuthority.recordVerdict).not.toHaveBeenCalled();
  });

  it('settles only natively confirmed whole-provider silence', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'byok' });
    storage.takeAuthority.classifyProvider.mockReturnValue('silence');
    storage.takeAuthority.readWinner.mockReturnValue({
      ordinal: 0,
      version: 'winner-1',
      silent: true,
    });
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      Object.assign(new Error('silence'), { code: 'GUARDED_PROVIDER_COMPLETION' }),
    );
    mountWithInitialUrl('openwhispr://ignored');
    jest.useFakeTimers();
    try {
      await act(async () => {
        mockBackgroundStartedListener?.();
        await mockRecordingStoppedListener?.(stopEvent('100-job'));
      });
      expect(storage.takeAuthority.recordVerdict).toHaveBeenCalledWith('100-job', 0, {
        kind: 'silence',
      });
      expect(storage.takeAuthority.stageKeyboardDelivery).not.toHaveBeenCalled();
      expect(mockReleaseWinnerAudio).toHaveBeenCalledWith(
        storage.takeAuthority,
        '100-job',
        'winner-1',
      );
      act(() => jest.runOnlyPendingTimers());
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let a local VAD guess settle a guarded Cloud take', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockAnalyzeSpeechActivity.mockResolvedValueOnce({
      noSpeechLikely: true,
      reason: 'quiet',
      durationMs: 1000,
      analyzedMs: 1000,
      speechActivityMs: 0,
      speechRatio: 0,
      peakDb: -60,
      averageDb: -72,
      noiseFloorDb: -75,
      thresholdDb: -45,
      confidence: 0.98,
    });
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        guardedTake: {
          takeId: '100-job',
          attempt: 0,
          usageIdentity: { userId: 'capture-account', isAnonymous: false },
        },
      }),
      expect.anything(),
    );
    expect(storage.takeAuthority.recordRecoveredSuccess).toHaveBeenCalledWith(
      '100-job',
      0,
      ['transfer-1'],
      expect.any(String),
    );
  });

  it('settles an on-device VAD silence without starting a provider transfer', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'local' });
    mockAnalyzeSpeechActivity.mockResolvedValueOnce({
      noSpeechLikely: true,
      reason: 'quiet',
      durationMs: 1000,
      analyzedMs: 1000,
      speechActivityMs: 0,
      speechRatio: 0,
      peakDb: -60,
      averageDb: -72,
      noiseFloorDb: -75,
      thresholdDb: -45,
      confidence: 0.98,
    });
    storage.takeAuthority.readWinner.mockReturnValue({
      ordinal: 0,
      version: 'winner-1',
      silent: true,
    });
    mountWithInitialUrl('openwhispr://ignored');
    jest.useFakeTimers();
    try {
      await act(async () => {
        mockBackgroundStartedListener?.();
        await mockRecordingStoppedListener?.(stopEvent('100-job'));
      });
      expect(storage.takeAuthority.bindProvider).toHaveBeenCalledWith('100-job', 0, 'local');
      expect(storage.takeAuthority.retainAudio).toHaveBeenCalledWith(
        '100-job',
        'file://recording.m4a',
        'm4a',
      );
      expect(mockReleaseWinnerAudio).toHaveBeenCalledWith(
        storage.takeAuthority,
        '100-job',
        'winner-1',
      );
      expect(storage.takeAuthority.recordVerdict).toHaveBeenCalledWith('100-job', 0, {
        kind: 'silence',
      });
      expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
      act(() => jest.runOnlyPendingTimers());
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds a provider result that has not established whole-file silence', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({ provider: 'byok' });
    storage.takeAuthority.classifyProvider.mockReturnValue('pending');
    mockTranscribeAndCleanup.mockRejectedValueOnce(
      Object.assign(new Error('provider completion pending'), {
        code: 'GUARDED_PROVIDER_COMPLETION',
      }),
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.takeAuthority.recordVerdict).not.toHaveBeenCalled();
    expect(storage.takeAuthority.stageKeyboardDelivery).not.toHaveBeenCalled();
    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        id: '100-job',
        takeTracked: true,
        audioUrl: 'file://retained.m4a',
      }),
      expect.objectContaining({ mayWrite: expect.any(Function) }),
    );
    const mayWrite = mockAddFailedTranscript.mock.calls[0][1].mayWrite;
    expect(mayWrite()).toBe(true);
    storage.takeAuthority.readContext.mockImplementationOnce(() => {
      throw new Error('covered');
    });
    expect(mayWrite()).toBe(false);
  });

  it('records a native confirmed provider failure before offering History Retry', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.takeAuthority.classifyCloud.mockReturnValue('failure');
    storage.takeAuthority.readWinner.mockReturnValue(null);
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('Service unavailable'));
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.takeAuthority.recordVerdict).toHaveBeenCalledWith('100-job', 0, {
      kind: 'failure',
    });
    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ takeTracked: true }),
      expect.anything(),
    );
  });

  it('records a failed on-device take before offering History Retry', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.takeAuthority.readContext.mockReturnValue(
      JSON.stringify({
        version: 1,
        source: 'keyboard',
        route: { provider: 'local' },
        tone: 'raw',
        translationTarget: null,
        language: 'en',
        localModel: null,
        cleanupEnabled: false,
        usageIdentity: null,
      }),
    );
    storage.takeAuthority.readWinner.mockReturnValue(null);
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('Local model failed'));
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });
    expect(storage.takeAuthority.recordVerdict).toHaveBeenCalledWith('100-job', 0, {
      kind: 'failure',
    });
    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ takeTracked: true }),
      expect.anything(),
    );
  });

  it('holds a stopped take when its saved settings cannot be read', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    storage.takeAuthority.readContext.mockImplementation(() => {
      throw new Error('journal unavailable');
    });
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => mockRecordingStoppedListener?.(stopEvent('100-job')));
    expect(mockTranscribeAndCleanup).not.toHaveBeenCalled();
  });
});

describe('useKeyboardHandoff — dictation fact', () => {
  const recordDictation = jest.mocked(recordDictationCompleted);

  async function finishJob(jobId = '100-job') {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? jobId : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      mockBackgroundStartedListener?.();
      await mockRecordingStoppedListener?.(stopEvent(jobId));
    });
  }

  it('reports a delivered keyboard dictation by its words as heard and its job', async () => {
    mockTranscribeAndCleanup.mockResolvedValueOnce({
      text: 'Raw transcript, cleaned and much longer than it was spoken.',
      originalText: 'raw transcript',
      transcription: {
        text: 'raw transcript',
        duration: 1,
        provider: 'byok',
        guardedTransferIds: ['transfer-1'],
      },
    });
    await finishJob();

    expect(recordDictation).toHaveBeenCalledTimes(1);
    expect(recordDictation).toHaveBeenCalledWith({
      context: expect.any(Object),
      captureId: '100-job',
      words: 2,
      provider: 'byok',
      source: 'keyboard',
      retranscribe: false,
    });
  });

  it('reports nothing the keyboard never received', async () => {
    storage.takeAuthority.stageKeyboardDelivery.mockImplementationOnce(() => {
      throw new Error('owner changed');
    });
    await finishJob();

    expect(recordDictation).not.toHaveBeenCalled();
  });

  it('reports nothing for a job a newer recording superseded', async () => {
    let activeJobId = '100-job';
    mockTranscribeAndCleanup.mockImplementationOnce(async () => {
      activeJobId = '200-job';
      return {
        text: 'clean transcript',
        originalText: 'raw transcript',
        transcription: {
          text: 'raw transcript',
          duration: 1,
          provider: 'cloud',
          guardedTransferIds: ['transfer-1'],
        },
      };
    });
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? activeJobId : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });

    expect(recordDictation).not.toHaveBeenCalled();
  });

  it('reports nothing for a spoken instruction to the voice agent', async () => {
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'byok',
      agentRoute: { mode: 'providers', scope: 'agent', providerId: 'openai', modelId: 'm' },
    });
    (readKeyboardAgentJob as jest.Mock).mockImplementation((id: string) =>
      id === '100-job' ? { jobId: '100-job', sessionId: 's', kind: 'compose' } : null,
    );
    mockTranscribe.mockResolvedValue({ text: 'write an email to Bob', provider: 'byok' });
    await finishJob();

    expect(recordDictation).not.toHaveBeenCalled();
  });
});

describe('keyboard capture identity through the real product-event queue', () => {
  async function startKeyboardRecording(kind: 'handoff' | 'native'): Promise<string> {
    const items = new Map<string, string>();
    storage.getItem.mockImplementation((key: string) => items.get(key) ?? null);
    storage.setItem.mockImplementation((key: string, value: string) => {
      items.set(key, value);
      return true;
    });
    storage.removeItem.mockImplementation((key: string) => items.delete(key));
    if (kind === 'handoff') {
      mountWithInitialUrl('openwhispr://keyboard-dictation');
      await waitFor(() => expect(storage.startNativeRecording).toHaveBeenCalled());
    } else {
      items.set('keyboard_recording_job_id', '100-job');
      mountWithInitialUrl('openwhispr://ignored');
      await act(async () => {
        mockBackgroundStartedListener?.();
      });
    }
    return items.get('keyboard_recording_job_id')!;
  }

  it.each(['handoff', 'native'] as const)(
    'does not count an anonymous %s recording that finishes after signup',
    async (kind): Promise<void> => {
      await mockProductEvents.signInAs({
        userId: 'anonymous',
        isAnonymous: true,
        cookie: 'anonymous-cookie',
      });
      const jobId = await startKeyboardRecording(kind);
      const transcription = deferred<{
        text: string;
        originalText: string;
        transcription: {
          text: string;
          duration: number;
          provider: string;
          guardedTransferIds: string[];
        };
      }>();
      mockTranscribeAndCleanup.mockReturnValueOnce(transcription.promise);
      let stopped!: Promise<void>;
      await act(async () => {
        stopped = mockRecordingStoppedListener!(stopEvent(jobId));
      });
      await mockProductEvents.signInAs(NEXT_ACCOUNT);
      await act(async () => {
        transcription.resolve({
          text: 'Delivered.',
          originalText: 'spoken before signup',
          transcription: {
            text: 'spoken before signup',
            duration: 1,
            provider: 'cloud',
            guardedTransferIds: ['transfer-1'],
          },
        });
        await stopped;
      });
      await mockProductEvents.settle();

      expect(JSON.parse(storage.getItem('keyboard_guarded_delivery')).text).toBe('Delivered.');
      expect(mockProductEvents.dictations()).toEqual([]);
      expect(mockProductEvents.countedWords()).toEqual({});
    },
  );

  it.each(['handoff', 'native'] as const)(
    'keeps the original %s account through a switch before the recording stops',
    async (kind): Promise<void> => {
      const jobId = await startKeyboardRecording(kind);
      await mockProductEvents.signInAs(NEXT_ACCOUNT);
      await act(async () => {
        await mockRecordingStoppedListener!(stopEvent(jobId));
      });
      await mockProductEvents.settle();

      expect(JSON.parse(storage.getItem('keyboard_guarded_delivery')).text).toBe(
        'clean transcript',
      );
      expect(mockProductEvents.dictations()).toEqual([]);
      expect(mockProductEvents.queuedDictations()).toEqual([
        expect.objectContaining({ owner_user_id: 'capture-account' }),
      ]);
      expect(mockProductEvents.countedWords()).toEqual({ 'capture-account': 2 });
      await mockProductEvents.signInAs(CAPTURE_ACCOUNT);
      await mockProductEvents.settle();
      expect(mockProductEvents.dictations()).toEqual([
        {
          owner: 'capture-account',
          cookie: 'capture-cookie',
          properties: expect.objectContaining({ source: 'keyboard', word_count: 2 }),
        },
      ]);
    },
  );

  it('delivers a native job without inventing an owner when its start was not observed', async (): Promise<void> => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener!(stopEvent('100-job'));
    });
    await mockProductEvents.settle();

    expect(storage.setItem).toHaveBeenCalledWith('keyboard_pending_transcript', 'clean transcript');
    expect(mockProductEvents.dictations()).toEqual([]);
  });
});

describe('keyboard translation', () => {
  const markTiming = (AppGroupStorage as unknown as { markKeyboardTiming: jest.Mock })
    .markKeyboardTiming;

  afterEach(() => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockReset().mockReturnValue(null);
  });

  it('passes the job snapshot as the target and records what was translated', async () => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockImplementation((jobId: string) =>
      jobId === '100-job' ? 'es' : null,
    );
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribeAndCleanup.mockImplementationOnce(
      async (
        _request: unknown,
        lifecycle: { onStage: (stage: string, details?: { fusedCleanup?: boolean }) => void },
      ) => {
        lifecycle.onStage('transcribing', { fusedCleanup: false });
        lifecycle.onStage('cleaning', { fusedCleanup: false });
        markTiming.mockClear();
        storage.setKeyboardStatus.mockClear();
        lifecycle.onStage('translating');
        return {
          text: 'Hola.',
          originalText: 'hello',
          translatedTo: 'es',
          transcription: { text: 'Hola.', duration: 1, provider: 'cloud', translatedTo: 'es' },
        };
      },
    );

    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });

    expect(mockTranscribeAndCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ translationTarget: 'es' }),
      expect.anything(),
    );
    // Translating keeps the keyboard's cleaning state and leaves cleanup's timing alone.
    expect(storage.setKeyboardStatus).toHaveBeenCalledWith('cleaning', null);
    expect(markTiming).toHaveBeenCalledWith('translate_start');
    expect(markTiming).not.toHaveBeenCalledWith('cleanup_start');
    expect(mockAddTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hola.', originalText: 'hello', translatedTo: 'es' }),
    );
  });

  it('sends no target when the snapshot is Off', async () => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockReturnValue(null);
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );

    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });

    const [request] = mockTranscribeAndCleanup.mock.calls[0] as [Record<string, unknown>];
    expect(request.translationTarget).toBeUndefined();
  });

  it('keeps the target on a failed row so a retry translates it', async () => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockReturnValue('es');
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('offline'));

    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.(stopEvent('100-job'));
    });

    expect(mockAddFailedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ translationTarget: 'es' }),
    );
  });

  it('translates a recovered orphan transcript with its job snapshot', async () => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockImplementation((jobId: string) =>
      jobId === '100-job' ? 'es' : null,
    );
    (translateTranscript as jest.Mock).mockResolvedValueOnce({ text: 'Hola.', translated: true });
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    });
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() =>
      expect(mockAddTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'Hola.',
          originalText: 'raw transcript',
          translatedTo: 'es',
        }),
        expect.any(Function),
      ),
    );
    expect(translateTranscript).toHaveBeenCalledWith(
      'clean transcript',
      expect.objectContaining({
        target: 'es',
        inferenceRoute: { mode: 'openwhispr', scope: 'cleanup' },
      }),
    );
  });

  it('translates an orphan the server already cleaned without cleaning it again', async () => {
    (readKeyboardTranslationSnapshot as jest.Mock).mockImplementation((jobId: string) =>
      jobId === '100-job' ? 'es' : null,
    );
    (translateTranscript as jest.Mock).mockResolvedValueOnce({ text: 'Hola.', translated: true });
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    });
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'Server cleaned text.';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_orphaned_transcript_cleaned_job_id') return '100-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() =>
      expect(mockAddTranscript).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Hola.', translatedTo: 'es' }),
        expect.any(Function),
      ),
    );
    expect(mockCleanupTranscript).not.toHaveBeenCalled();
    expect(translateTranscript).toHaveBeenCalledWith(
      'Server cleaned text.',
      expect.objectContaining({ target: 'es' }),
    );
    expect(storage.removeItem).toHaveBeenCalledWith('keyboard_orphaned_transcript_cleaned_job_id');
  });

  it('still cleans an orphan whose cleaned mark belongs to another job', async () => {
    (readKeyboardInferenceRoute as jest.Mock).mockReturnValue({
      provider: 'cloud',
      cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
    });
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'keyboard_orphaned_raw_transcript') return 'raw transcript';
      if (key === 'keyboard_orphaned_raw_transcript_job_id') return '100-job';
      if (key === 'keyboard_orphaned_transcript_cleaned_job_id') return '99-job';
      if (key === 'keyboard_recording_job_id') return '100-job';
      return null;
    });

    mountWithInitialUrl('openwhispr://ignored');

    await waitFor(() =>
      expect(mockAddTranscript).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'clean transcript' }),
        expect.any(Function),
      ),
    );
    expect(mockCleanupTranscript).toHaveBeenCalled();
  });

  it('prefers VAD durationMs over recordingDurationMs for spokenDurationMs and falls back when VAD is null', async () => {
    storage.getItem.mockImplementation((key: string) =>
      key === 'keyboard_recording_job_id' ? '100-job' : null,
    );
    mockAnalyzeSpeechActivity.mockResolvedValueOnce({
      noSpeechLikely: false,
      durationMs: 2840.6,
    });

    mountWithInitialUrl('openwhispr://ignored');
    await act(async () => {
      await mockRecordingStoppedListener?.({ ...stopEvent('100-job'), recordingDurationMs: 3500 });
    });

    expect(mockAddTranscript).toHaveBeenLastCalledWith(
      expect.objectContaining({ spokenDurationMs: 2841 }),
    );

    mockAnalyzeSpeechActivity.mockResolvedValueOnce(null);
    mockTranscribeAndCleanup.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await mockRecordingStoppedListener?.({ ...stopEvent('100-job'), recordingDurationMs: 3500 });
    });

    expect(mockAddFailedTranscript).toHaveBeenLastCalledWith(
      expect.objectContaining({ spokenDurationMs: 3500 }),
    );
  });
});
