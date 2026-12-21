import { transcribeAndCleanup } from '@/lib/transcribeAndCleanup';
import { TranscriptionService } from '@/services/transcription/TranscriptionService';
import { cleanupTranscript } from '@/lib/cleanupTranscript';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/services/transcription/TranscriptionService', () => ({
  TranscriptionService: {
    transcribe: jest.fn(async () => ({
      text: 'the meeting starts at noon',
      provider: 'cloud',
      duration: 2,
    })),
    transcribeWithCloudCleanup: jest.fn(),
    canAttemptFusedCloudCleanup: jest.fn(() => true),
    requestNeedsChunking: jest.fn(async () => false),
    isFusedCleanupUnavailableError: jest.fn(() => false),
  },
  isLocalModelMissingError: jest.fn(() => false),
}));
jest.mock('@/lib/cleanupTranscript', () => ({
  cleanupTranscript: jest.fn(async () => 'The meeting starts at noon.'),
}));
jest.mock('@/lib/permissions', () => ({ isNoSpeechError: jest.fn(() => false) }));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: { cleanupEnabled: true } }) },
}));
let mockUser = { id: 'member', isAnonymous: false };
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: mockUser }) },
}));
jest.mock('@/store/useSnippetsStore', () => ({
  useSnippetsStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useDictionaryStore', () => ({
  useDictionaryStore: { getState: () => ({ isLoaded: true, entries: [] }) },
}));
jest.mock('@/store/useCustomPromptsStore', () => ({
  getActiveCustomCleanupPrompt: () => undefined,
}));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'member', isAnonymous: false };
});

it('the approved Raw tone keeps the spoken transcript without a cleanup request', async () => {
  const result = await transcribeAndCleanup({
    audioUri: 'file://meeting.wav',
    provider: 'cloud',
    requestContext: 'keyboard',
    keyboardTone: 'raw',
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
  expect(result.text).toBe('the meeting starts at noon');
  expect(result.originalText).toBe('the meeting starts at noon');
  expect(result.cleanupApplied).toBe(false);
  expect(TranscriptionService.transcribeWithCloudCleanup).not.toHaveBeenCalled();
  expect(cleanupTranscript).not.toHaveBeenCalled();
});

it('Raw also avoids fused cleanup for an anonymous dictation', async () => {
  mockUser = { id: 'guest', isAnonymous: true };
  const result = await transcribeAndCleanup({
    audioUri: 'file://meeting.wav',
    provider: 'cloud',
    requestContext: 'keyboard',
    keyboardTone: 'raw',
    cleanupRoute: { mode: 'openwhispr', scope: 'cleanup' },
  });
  expect(result.text).toBe('the meeting starts at noon');
  expect(TranscriptionService.transcribeWithCloudCleanup).not.toHaveBeenCalled();
  expect(cleanupTranscript).not.toHaveBeenCalled();
});
