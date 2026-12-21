import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// Source: the captain asked for profile pairing of transcribe and cleanup models, with
// per-profile request options, and OPEN-67's re-review found the settings incomplete.
const mockUpdateConfig = jest.fn(async () => undefined);
let mockConfig: Record<string, unknown> | null = null;

jest.mock('@/components/ui/Text', () => ({ Text: require('react-native').Text }));
jest.mock('@/components/ui/SystemIcon', () => ({ SystemIcon: () => null }));
jest.mock('@/hooks/useKeyboardHeight', () => ({ useKeyboardHeight: () => 0 }));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: (selector: (state: unknown) => unknown) =>
    selector({ config: mockConfig, updateConfig: mockUpdateConfig }),
}));

import DictationProfilesScreen from '../DictationProfilesScreen';

const savedProfile = () => {
  const call = mockUpdateConfig.mock.calls.at(-1) as unknown as [
    { dictationProfiles: { profiles: Record<string, unknown>[] } },
  ];
  return call[0].dictationProfiles.profiles[0];
};

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig = { dictationProfiles: { activeId: 'online', profiles: [] } };
});

describe('DictationProfilesScreen — models', () => {
  it('saves the speech and cleanup models picked for a profile', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Speech model Parakeet v3'));
    fireEvent.press(screen.getByLabelText('Cleanup model Apple Intelligence'));
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(savedProfile()).toMatchObject({
      id: 'online',
      speech: { kind: 'local', modelId: 'parakeet-v3' },
      text: { kind: 'apple' },
    });
  });

  it('turns cleanup off for one profile', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model No cleanup'));
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(savedProfile()).toMatchObject({ id: 'online', text: { kind: 'none' } });
  });

  it('saves speech request JSON and refuses JSON that sets the audio', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    const field = screen.getByLabelText('Speech custom JSON');
    fireEvent.changeText(field, '{"file": "x"}');
    expect(screen.getAllByText("That JSON can't be used here.")).toHaveLength(1);
    fireEvent.changeText(field, '{"temperature": 0}');
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(savedProfile()).toMatchObject({ speechOptions: { customJson: '{"temperature": 0}' } });
  });

  it('refuses to save while the speech JSON sets the audio', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.changeText(screen.getByLabelText('Speech custom JSON'), '{"file": "x"}');
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('offers Offline only on-device models', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Offline'));
    expect(screen.queryByLabelText('Speech model OpenAI gpt-transcribe')).toBeNull();
    expect(screen.queryByLabelText('Speech model Your setting')).toBeNull();
    expect(screen.queryByLabelText('Cleanup model OpenAI gpt-6-luna')).toBeNull();
    expect(screen.queryByLabelText('Cleanup model Your setting')).toBeNull();
    expect(screen.getByLabelText('Cleanup model Apple Intelligence')).toBeTruthy();
  });

  it('shows no request options for a local speech model', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Offline'));
    expect(screen.queryByLabelText('Speech custom JSON')).toBeNull();
  });
});

describe('DictationProfilesScreen — scope', () => {
  it('tells the user the profile applies to the app and the keyboard', () => {
    render(<DictationProfilesScreen />);
    expect(screen.getByText(/apply to dictation in the app and in the keyboard/)).toBeTruthy();
    expect(screen.queryByText(/keyboard keeps using your AI Models settings/)).toBeNull();
  });
});
