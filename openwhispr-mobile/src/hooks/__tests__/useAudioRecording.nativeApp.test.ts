import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useAudioRecording } from '../useAudioRecording';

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
const mockAuthority = {
  createAppCapture: jest.fn(() => 1),
  cancelAppCapture: jest.fn(async (id: string) => {
    mockListener?.({ takeId: id, reason: 'app.cancel' });
    return true;
  }),
  readContext: jest.fn(() => '{}'),
  retainAudio: jest.fn(async () => 'file:///retained.wav'),
  bindProvider: jest.fn(),
  classifyCloud: jest.fn(() => 'pending'),
  classifyProvider: jest.fn(() => 'pending'),
  recordVerdict: jest.fn((_id: string, ordinal: number, verdict: any) => {
    mockWinner = {
      ordinal,
      version: 'winner-1',
      payload: verdict.payload,
      silent: false,
      historyAcknowledged: false,
    };
    return ordinal;
  }),
  readWinner: jest.fn(() => mockWinner),
  releaseAudio: jest.fn(async () => true),
  copyAppInitial: jest.fn(async () => true),
  claimAppDelivery: jest.fn(() => 'Hello world.'),
};
const mockSaveWinner = jest.fn(async () => {
  mockWinner.historyAcknowledged = true;
  return true;
});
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

jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    takeAuthority: mockAuthority,
    startAppRecording: mockStart,
    stopAppRecording: mockStop,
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
}));
jest.mock('@/components/ui/PermissionAlert', () => ({ showPermissionAlert: jest.fn() }));
jest.mock('@/store/useTranscriptStore', () => ({
  createTranscriptId: () => '1731000000000-app',
  useTranscriptStore: Object.assign(
    (selector: any) => selector({ addTranscript: jest.fn(), addFailedTranscript: jest.fn() }),
    { getState: () => ({ saveTakeWinner: mockSaveWinner }) },
  ),
}));
jest.mock('@/lib/inferenceRouting', () => ({
  snapshotTranscriptionJob: () => ({ provider: 'cloud' }),
  snapshotTextInference: () => ({}),
  getPickedLocalModel: () => null,
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: { cleanupEnabled: true } }) },
}));
jest.mock('@/lib/transcribeAndCleanup', () => ({
  transcribeAndCleanup: jest.fn(async () => ({
    text: 'Hello world.',
    originalText: 'hello world',
    transcription: { provider: 'cloud', duration: 1 },
  })),
}));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  isLocalModelMissingError: () => false,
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
