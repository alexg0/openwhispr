import { tryWithSourceAudio } from '@/lib/tryWithProfiles';

// "Try with…" reads the seven-day copy for a legacy Home row too: the keeper copies it aside
// while the row's own audioUrl is cleared.
const mockKept = jest.fn();
jest.mock('@/lib/keptTakeAudio', () => ({ keptTakeAudioFor: (id: string) => mockKept(id) }));
jest.mock('@/lib/inferenceRouting', () => ({ isOfflineProfile: jest.fn() }));
jest.mock('@/store/useConfigStore', () => ({ useConfigStore: { getState: () => ({}) } }));
jest.mock('@/store/useProcessingModeStore', () => ({
  useProcessingModeStore: { getState: () => ({ activeMode: 'cloud' }) },
}));

const legacyRow = {
  id: 'row-1',
  requestContext: 'recording' as const,
  localOnly: false,
  takeTracked: undefined,
  audioUrl: undefined,
};

it('finds the kept copy of a legacy row whose audioUrl is cleared', () => {
  mockKept.mockReturnValue({ id: 'row-1', uri: 'file://kept.wav', expiresAt: 1 });
  expect(tryWithSourceAudio(legacyRow)).toBe('file://kept.wav');
});

it('has no source when neither the row nor the index holds audio', () => {
  mockKept.mockReturnValue(undefined);
  expect(tryWithSourceAudio(legacyRow)).toBeUndefined();
});

it('never reads the own file of a legacy row the index never kept, which may be a note dictation', () => {
  mockKept.mockReturnValue(undefined);
  expect(
    tryWithSourceAudio({ ...legacyRow, audioUrl: 'file://note-dictation.m4a' }),
  ).toBeUndefined();
});
