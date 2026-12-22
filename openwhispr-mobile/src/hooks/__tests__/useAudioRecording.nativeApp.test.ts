import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useAudioRecording } from '../useAudioRecording';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { recordDictationCompleted } from '@/lib/productEvents';

let mockListener:
  | ((event: {
      takeId: string;
      reason: string;
      fileUri?: string;
      fileName?: string;
      mimeType?: string;
    }) => void)
  | undefined;
let mockWinner: any;
let mockContextRaw = '';
let mockProvider = 'cloud';
let mockRows: any[] = [];
const mockAuthority = {
  createAppCapture: jest.fn((_id: string, context: string) => {
    mockContextRaw = context;
    return 1;
  }),
  cancelAppCapture: jest.fn(async (id: string) => {
    mockListener?.({ takeId: id, reason: 'app.cancel' });
    return true;
  }),
  readContext: jest.fn(() => mockContextRaw),
  readAudio: jest.fn(() => 'file:///retained.wav'),
  registerRetry: jest.fn(() => 1),
  registerRetryWithContext: jest.fn(() => 1),
  retainAudio: jest.fn(async () => 'file:///retained.wav'),
  bindProvider: jest.fn(),
  classifyCloud: jest.fn(() => 'pending'),
  classifyProvider: jest.fn(() => 'pending'),
  recordVerdict: jest.fn((_id: string, ordinal: number, verdict: any) => {
    if (verdict.kind !== 'success') return null;
    mockWinner = {
      ordinal,
      version: 'winner-1',
      payload: verdict.payload,
      silent: false,
      historyAcknowledged: false,
    };
    return ordinal;
  }),
  recordRecoveredSuccess: jest.fn(
    (_id: string, ordinal: number, _transfers: string[], payload: string) => {
      mockWinner = {
        ordinal,
        version: 'winner-1',
        payload,
        silent: false,
        historyAcknowledged: false,
      };
      return ordinal;
    },
  ),
  readWinner: jest.fn(() => mockWinner),
  copyAppInitial: jest.fn(async () => true),
  claimAppDelivery: jest.fn(() => 'Hello world.'),
};
const mockSaveWinner = jest.fn(async () => {
  mockWinner.historyAcknowledged = true;
  return true;
});
const mockAddFailed = jest.fn(async (row: any) => {
  mockRows = [row];
});
const mockSnapshotProfileJob = jest.fn((..._args: unknown[]) => undefined);
const mockComplete = jest.fn();
const mockError = jest.fn();
const mockStart = jest.fn(async () => true);
const mockStop = jest.fn(async (id: string) => {
  mockListener?.({
    takeId: id,
    reason: 'app.user',
    fileUri: 'file:///recorded.wav',
    fileName: 'recorded.wav',
    mimeType: 'audio/wav',
  });
  return true;
});
const mockRecorder = {
  isRecording: false,
  uri: 'file:///recorded.wav',
  stop: jest.fn(),
  record: jest.fn(),
  prepareToRecordAsync: jest.fn(),
};
const mockAudio = {
  getRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
};

const mockKeptStore: { entries: unknown } = { entries: [] };
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    loadKeptTakeAudio: () => mockKeptStore.entries,
    saveKeptTakeAudio: (entries: unknown[]) => {
      mockKeptStore.entries = entries;
    },
  },
}));

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    // A getter: the store's imports load this module before `mockAuthority` is assigned.
    get takeAuthority() {
      return mockAuthority;
    },
    startAppRecording: (...args: unknown[]) => (mockStart as any)(...args),
    stopAppRecording: (...args: unknown[]) => (mockStop as any)(...args),
  },
  addAppRecordingStoppedListener: (fn: typeof mockListener) => {
    mockListener = fn;
    return {
      remove: () => {
        mockListener = undefined;
      },
    };
  },
}));
jest.mock('../../lib/nativeKeyboardContext', () => ({
  encodeNativeAppContext: (value: object) =>
    JSON.stringify({
      ...value,
      version: 1,
      source: 'app',
      tone: 'default',
      translationTarget: null,
    }),
  decodeNativeTakeContext: JSON.parse,
}));
jest.mock('@/lib/captureLease', () => ({
  acquireCaptureLease: jest.fn(),
  releaseCaptureLease: jest.fn(),
  isCaptureLeaseHeld: jest.fn(() => false),
  isDictationLeaseHeld: jest.fn(() => false),
}));
jest.mock('@/components/ui/PermissionAlert', () => ({ showPermissionAlert: jest.fn() }));
jest.mock('@/store/useTranscriptStore', () => ({
  createTranscriptId: () => '1731000000000-app',
  useTranscriptStore: Object.assign(
    (selector: any) => selector({ addTranscript: jest.fn(), addFailedTranscript: mockAddFailed }),
    { getState: () => ({ saveTakeWinner: mockSaveWinner, transcripts: mockRows }) },
  ),
}));
jest.mock('@/lib/inferenceRouting', () => ({
  snapshotTranscriptionJob: () => ({ provider: mockProvider }),
  snapshotTextInference: () => ({}),
  snapshotProfileJob: (...args: unknown[]) => mockSnapshotProfileJob(...args),
  getPickedLocalModel: () => null,
}));
let mockKeepAudio = true;
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: {
    getState: () => ({ config: { cleanupEnabled: true, keepSuccessfulAudio: mockKeepAudio } }),
  },
}));
jest.mock('@/lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: jest.fn(async () => ({
    text: 'Hello world.',
    originalText: 'hello world',
    transcription: { provider: 'cloud', duration: 1, guardedTransferIds: ['transfer-1'] },
  })),
}));
const mockTranscribe = jest.mocked(transcribeAndCleanup);
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => ({ isInitialized: true, user: { id: 'user-1', isAnonymous: false } }),
  },
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'private' }) },
}));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  isLocalModelMissingError: (error: any) => error?.code === 'LOCAL_MISSING',
}));
jest.mock('@/lib/speechActivity', () => ({
  analyzeSpeechActivity: async () => null,
  createNoSpeechError: () => new Error('No speech'),
}));
jest.mock('@/lib/transcriptAudio', () => ({
  retainTranscriptAudio: jest.fn(),
  deleteManagedTranscriptAudio: jest.fn(),
}));
jest.mock('@/lib/usageLimitError', () => ({ isUsageLimitError: () => false }));
jest.mock('@/lib/transcriptionLanguage', () => ({ getPreferredTranscriptionLanguage: () => 'en' }));
jest.mock('@/lib/productEvents', () => ({
  captureDictationContext: () => ({
    identity: { userId: 'user-1', isAnonymous: false, cookie: 'secret' },
  }),
  recordDictationCompleted: jest.fn(),
}));
jest.mock('expo-audio', () => ({ useAudioRecorder: () => mockRecorder }));
jest.mock('@/utils/expoAudio', () => ({
  getExpoAudioModule: () => ({ AudioModule: mockAudio }),
  isExpoAudioAvailable: () => true,
  getDefaultRecorderOptions: () => ({}),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockWinner = null;
  mockRows = [];
  mockProvider = 'cloud';
  mockContextRaw = '';
});
it('follows the active dictation profile only where the screen asks for it', async () => {
  const noteDictation = renderHook(() =>
    useAudioRecording({ recordsDictation: true, onComplete: mockComplete, onError: mockError }),
  );
  await act(async () => {
    await noteDictation.result.current.startRecording();
  });
  expect(mockSnapshotProfileJob).not.toHaveBeenCalled();
  await act(async () => {
    await noteDictation.result.current.stopRecording();
  });
  noteDictation.unmount();

  const home = renderHook(() =>
    useAudioRecording({
      recordsDictation: true,
      followsDictationProfile: true,
      onComplete: mockComplete,
      onError: mockError,
    }),
  );
  await act(async () => {
    await home.result.current.startRecording();
  });
  expect(mockSnapshotProfileJob).toHaveBeenCalledTimes(1);
});
it('starts a native app take and delivers only after History acknowledges it', async () => {
  const hook = renderHook(() =>
    useAudioRecording({ recordsDictation: true, onComplete: mockComplete, onError: mockError }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
  });
  expect(mockAuthority.createAppCapture).toHaveBeenCalledWith(
    '1731000000000-app',
    expect.not.stringContaining('secret'),
  );
  expect(mockStart).toHaveBeenCalledWith('1731000000000-app');
  await act(async () => {
    await hook.result.current.stopRecording();
  });
  expect(mockAuthority.retainAudio).toHaveBeenCalledWith(
    '1731000000000-app',
    'file:///recorded.wav',
    'wav',
    false,
  );
  expect(mockSaveWinner).toHaveBeenCalledWith('1731000000000-app');
  expect(mockComplete).toHaveBeenCalledWith('Hello world.', { nativeCopied: false });
  expect(mockRecorder.record).not.toHaveBeenCalled();
});
it('uses the native one-shot copy for a Home take', async () => {
  const hook = renderHook(() =>
    useAudioRecording({ recordsDictation: true, nativeDelivery: 'copy', onComplete: mockComplete }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.stopRecording();
  });
  expect(mockAuthority.copyAppInitial).toHaveBeenCalledWith('1731000000000-app', 'winner-1');
  expect(mockComplete).toHaveBeenCalledWith('Hello world.', { nativeCopied: true });
  expect(mockAuthority.claimAppDelivery).not.toHaveBeenCalled();
});

it('processes a native interruption even when the user did not press Stop', async () => {
  const hook = renderHook(() =>
    useAudioRecording({ recordsDictation: true, onComplete: mockComplete }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
  });
  await act(async () => {
    mockListener?.({
      takeId: '1731000000000-app',
      reason: 'interruption',
      fileUri: 'file:///recorded.wav',
      fileName: 'recorded.wav',
    });
  });
  await waitFor(() =>
    expect(mockComplete).toHaveBeenCalledWith('Hello world.', { nativeCopied: false }),
  );
});
it('saves an active recording when its view unmounts without inserting into the closed view', async () => {
  const hook = renderHook(() =>
    useAudioRecording({ recordsDictation: true, onComplete: mockComplete }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
  });
  await act(async () => {
    hook.unmount();
  });
  await waitFor(() => expect(mockSaveWinner).toHaveBeenCalledWith('1731000000000-app'));
  expect(mockComplete).not.toHaveBeenCalled();
  expect(mockStop).toHaveBeenCalledWith('1731000000000-app');
});

it('offers a consented Cloud retry when the captured local model is missing', async () => {
  mockProvider = 'local';
  mockTranscribe.mockRejectedValueOnce(
    Object.assign(new Error('Model missing'), { code: 'LOCAL_MISSING' }),
  );
  const prompt = jest.fn();
  const hook = renderHook(() =>
    useAudioRecording({
      recordsDictation: true,
      onComplete: mockComplete,
      onLocalModelMissing: prompt,
      onError: mockError,
    }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.stopRecording();
  });
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(mockAddFailed).toHaveBeenCalled();
  await act(async () => {
    prompt.mock.calls[0][0]();
  });
  await waitFor(() =>
    expect(mockAuthority.registerRetryWithContext).toHaveBeenCalledWith(
      '1731000000000-app',
      expect.stringContaining('"cloudFallbackConsent":true'),
    ),
  );
  await waitFor(() => expect(mockSaveWinner).toHaveBeenCalledWith('1731000000000-app'));
  expect(mockComplete).not.toHaveBeenCalled();
});

it('commits Cancel for the active owner without transcribing the stopped file', async () => {
  const hook = renderHook(() =>
    useAudioRecording({ recordsDictation: true, onComplete: mockComplete }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.cancelRecording();
  });
  expect(mockAuthority.cancelAppCapture).toHaveBeenCalledWith('1731000000000-app');
  expect(mockAuthority.retainAudio).not.toHaveBeenCalled();
  expect(mockComplete).not.toHaveBeenCalled();
});

const OFFLINE_JOB = {
  provider: 'local',
  profile: {
    profileId: 'offline',
    dictation: { mode: 'local' },
    cleanup: { mode: 'local' },
    cleanupOptions: {},
  },
};

it('keeps a native Offline take out of analytics and marks the result local-only', async () => {
  mockProvider = 'local';
  mockSnapshotProfileJob.mockReturnValueOnce(OFFLINE_JOB as never);
  const hook = renderHook(() =>
    useAudioRecording({
      recordsDictation: true,
      followsDictationProfile: true,
      onComplete: mockComplete,
      onError: mockError,
    }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.stopRecording();
  });
  expect(mockComplete).toHaveBeenCalledWith('Hello world.', {
    nativeCopied: false,
    localOnly: true,
  });
  expect(jest.mocked(recordDictationCompleted)).not.toHaveBeenCalled();
});

it('never offers Cloud when a native Offline take is missing its model', async () => {
  mockProvider = 'local';
  mockSnapshotProfileJob.mockReturnValueOnce(OFFLINE_JOB as never);
  mockTranscribe.mockRejectedValueOnce(
    Object.assign(new Error('Model missing'), { code: 'LOCAL_MISSING' }),
  );
  const prompt = jest.fn();
  const hook = renderHook(() =>
    useAudioRecording({
      recordsDictation: true,
      followsDictationProfile: true,
      onComplete: mockComplete,
      onLocalModelMissing: prompt,
      onError: mockError,
    }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.stopRecording().catch(() => undefined);
  });
  expect(mockAddFailed).toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
});

it('runs a consented Cloud retry of a pinned profile take without that profile', async () => {
  mockProvider = 'local';
  mockSnapshotProfileJob.mockReturnValueOnce({
    provider: 'local',
    profile: {
      profileId: 'hybrid',
      dictation: { mode: 'local', modelId: 'parakeet-v3' },
      cleanup: { mode: 'openwhispr' },
      cleanupOptions: { prompt: 'Tidy: ${output}' },
    },
  } as never);
  mockTranscribe.mockRejectedValueOnce(
    Object.assign(new Error('Model missing'), { code: 'LOCAL_MISSING' }),
  );
  const prompt = jest.fn();
  const hook = renderHook(() =>
    useAudioRecording({
      recordsDictation: true,
      followsDictationProfile: true,
      onComplete: mockComplete,
      onLocalModelMissing: prompt,
      onError: mockError,
    }),
  );
  await act(async () => {
    await hook.result.current.startRecording();
    await hook.result.current.stopRecording();
  });
  expect(JSON.parse(mockContextRaw).profile).toMatchObject({ profileId: 'hybrid' });
  await act(async () => {
    prompt.mock.calls[0][0]();
  });
  await waitFor(() => expect(mockAuthority.registerRetryWithContext).toHaveBeenCalled());
  const saved = JSON.parse((mockAuthority.registerRetryWithContext.mock.calls as any)[0][1]);
  expect(saved.cloudFallbackConsent).toBe(true);
  expect(saved.profile).toBeUndefined();
});

describe('asking the store to keep a settled take’s recording', () => {
  const flagged = () => JSON.parse(mockContextRaw).keepAudio;
  const record = async (options: Record<string, unknown>) => {
    const hook = renderHook(() =>
      useAudioRecording({ onComplete: mockComplete, onError: mockError, ...options }),
    );
    await act(async () => {
      await hook.result.current.startRecording();
    });
  };

  it('marks an app Home dictation take while keeping is on', async () => {
    mockKeepAudio = true;
    await record({ recordsDictation: true, followsDictationProfile: true });
    expect(flagged()).toBe(true);
  });

  it('leaves the mark off once the person turned keeping off', async () => {
    mockKeepAudio = false;
    await record({ recordsDictation: true, followsDictationProfile: true });
    expect(flagged()).toBeUndefined();
  });

  it('leaves a note dictation unmarked', async () => {
    mockKeepAudio = true;
    await record({ recordsDictation: true });
    expect(flagged()).toBeUndefined();
  });
});
