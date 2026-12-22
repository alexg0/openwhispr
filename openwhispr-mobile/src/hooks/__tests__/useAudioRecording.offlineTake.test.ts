// Offline dictation (both stages on this iPhone) through the in-app recorder: no server contact, no analytics.
import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { useAudioRecording, type UseAudioRecordingOptions } from '../useAudioRecording';
import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { isLocalModelMissingError } from '@/services/transcription/TranscriptionService';
import { isUsageLimitError } from '@/lib/usageLimitError';
import { recordDictationCompleted } from '@/lib/productEvents';
import {
  CAPTURE_ACCOUNT,
  NEXT_ACCOUNT,
  createProductEventsCaptureRig,
} from './helpers/productEventsCaptureRig';

const mockKeptStore: { entries: unknown } = { entries: [] };
jest.mock('../../../modules/app-group-storage/src', () => ({ AppGroupStorage: {} }));
jest.mock('../../../modules/background-uploader/src', () => ({ BackgroundUploader: {} }));
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    loadKeptTakeAudio: () => mockKeptStore.entries,
    saveKeptTakeAudio: (entries: unknown[]) => {
      mockKeptStore.entries = entries;
    },
  },
}));

jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  deleteAsync: jest.fn(async () => undefined),
}));

// Meetings' capture lease reaches Sentry and the native module, neither of which loads under
// Jest; dictation never touches it.
jest.mock('@/lib/captureLease', () => ({
  acquireCaptureLease: jest.fn(),
  releaseCaptureLease: jest.fn(),
  isCaptureLeaseHeld: jest.fn(() => false),
  isDictationLeaseHeld: jest.fn(() => false),
}));

// permissions.ts re-exports the alert helper, which reaches nativewind through
// the UI layer — untransformable here and irrelevant to the branch under test.
jest.mock('@/components/ui/PermissionAlert', () => ({ showPermissionAlert: jest.fn() }));

const mockAddTranscript = jest.fn(async () => undefined);
const mockAddFailedTranscript = jest.fn(async () => undefined);
jest.mock('@/store/useTranscriptStore', () => ({
  createTranscriptId: jest.fn(() => 'test-id'),
  useTranscriptStore: (selector: (state: unknown) => unknown) =>
    selector({ addTranscript: mockAddTranscript, addFailedTranscript: mockAddFailedTranscript }),
}));

const mockOfflineRoute = {
  provider: 'local',
  profile: {
    profileId: 'offline',
    dictation: { mode: 'local', model: 'whisper-base' },
    cleanup: { mode: 'local', model: 'apple' },
    cleanupEnabled: true,
    cleanupOptions: {},
    speechOptions: {},
  },
};
jest.mock('@/lib/inferenceRouting', () => ({
  snapshotTranscriptionJob: () => ({ provider: 'local' }),
  snapshotTextInference: () => ({}),
  snapshotProfileJob: () => mockOfflineRoute,
}));

jest.mock('@/lib/transcribeAndCleanup', () => ({ transcribeAndCleanup: jest.fn() }));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  isLocalModelMissingError: jest.fn(() => false),
}));
jest.mock('@/lib/speechActivity', () => ({
  analyzeSpeechActivity: jest.fn(async () => null),
  createNoSpeechError: jest.fn(() => new Error('No speech detected')),
}));
jest.mock('@/lib/transcriptAudio', () => ({
  retainTranscriptAudio: jest.fn(async () => 'file:///docs/transcript-audio/test-id.wav'),
  deleteManagedTranscriptAudio: jest.fn(async () => undefined),
}));
jest.mock('@/lib/usageLimitError', () => ({ isUsageLimitError: jest.fn(() => false) }));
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
jest.mock('@/lib/transcriptionLanguage', () => ({
  getPreferredTranscriptionLanguage: jest.fn(() => 'en'),
}));

// jest hoists mock factories above the module body, so anything they close over
// has to be mock-prefixed to survive the hoist.
const mockRecorder = {
  isRecording: false,
  uri: 'file:///tmp/rec.wav',
  prepareToRecordAsync: jest.fn(async () => undefined),
  record: jest.fn(),
  stop: jest.fn(async () => undefined),
};

const mockAudioModule = {
  getRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestNotificationPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setAudioModeAsync: jest.fn(async () => undefined),
};

jest.mock('expo-audio', () => ({ useAudioRecorder: () => mockRecorder }));
jest.mock('@/utils/expoAudio', () => ({
  getExpoAudioModule: () => ({ AudioModule: mockAudioModule }),
  isExpoAudioAvailable: () => true,
  getDefaultRecorderOptions: () => ({}),
}));

const mockTranscribe = jest.mocked(transcribeAndCleanup);

const transcribed = (
  text: string,
  originalText = text,
  provider = 'cloud',
): Awaited<ReturnType<typeof transcribeAndCleanup>> =>
  ({
    text,
    originalText,
    transcription: { duration: 1, provider },
  }) as Awaited<ReturnType<typeof transcribeAndCleanup>>;

async function recordAndStop(options: UseAudioRecordingOptions): Promise<{ stopError: unknown }> {
  const { result } = renderHook(() => useAudioRecording(options));
  await act(async () => {
    await result.current.startRecording();
  });
  mockRecorder.isRecording = true;
  let stopError: unknown;
  await act(async () => {
    await result.current.stopRecording().catch((error: unknown) => {
      stopError = error;
    });
  });
  return { stopError };
}

const originalPlatform = Platform.OS;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockProductEvents = createProductEventsCaptureRig();
  jest.clearAllMocks();
  mockTranscribe.mockReset();
  jest.mocked(isLocalModelMissingError).mockReturnValue(false);
  jest.mocked(isUsageLimitError).mockReturnValue(false);
  mockRecorder.isRecording = false;
});

afterEach(async (): Promise<void> => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
  await mockProductEvents.settle();
});

const mockRecordDictation = jest.mocked(recordDictationCompleted);
const offlineOptions = { recordsDictation: true, followsDictationProfile: true } as const;

it('an Offline take is saved local-only, reported local-only and sent to no analytics', async () => {
  mockTranscribe.mockResolvedValue(
    transcribed('Meet Dana at three.', 'meet dana at three', 'local'),
  );
  const onComplete = jest.fn();

  await recordAndStop({ ...offlineOptions, onComplete });

  expect(mockAddTranscript).toHaveBeenCalledWith(expect.objectContaining({ localOnly: true }));
  expect(onComplete).toHaveBeenCalledWith('Meet Dana at three.', {
    nativeCopied: false,
    localOnly: true,
  });
  expect(mockRecordDictation).not.toHaveBeenCalled();
});

it('a failed Offline take keeps its local-only restriction for Retry', async () => {
  mockTranscribe.mockRejectedValue(new Error('Decoder failed'));

  await recordAndStop({ ...offlineOptions, onError: jest.fn() });

  expect(mockAddFailedTranscript).toHaveBeenCalledWith(
    expect.objectContaining({ localOnly: true }),
  );
});

it('an Offline take whose model is missing never offers the cloud', async () => {
  const missing = new Error('Local model missing');
  mockTranscribe.mockRejectedValue(missing);
  jest.mocked(isLocalModelMissingError).mockImplementation((error) => error === missing);
  const onLocalModelMissing = jest.fn();
  const onError = jest.fn();

  await recordAndStop({ ...offlineOptions, onLocalModelMissing, onError });

  expect(onLocalModelMissing).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(missing);
  expect(mockAddFailedTranscript).toHaveBeenCalledWith(
    expect.objectContaining({ localOnly: true }),
  );
});
