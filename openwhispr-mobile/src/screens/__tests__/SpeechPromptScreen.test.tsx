// Goal: the written speech prompt is saved, and a failed save is reported, not celebrated.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

let mockError: string | null = null;
const mockUpdateConfig = jest.fn(async () => {});
const mockHaptics = jest.fn();

jest.mock('@/components/ui/Text', () => ({ Text: require('react-native').Text }));
jest.mock('@/components/ui/SettingsScreen', () => ({
  SettingsScreen: require('react-native').View,
}));
jest.mock('@/components/ui/SettingsSection', () => ({
  SettingsSection: require('react-native').View,
}));
jest.mock('@/hooks/useKeyboardHeight', () => ({ useKeyboardHeight: () => 0 }));
jest.mock('@/lib/utils', () => ({ safeHaptics: (kind: string) => mockHaptics(kind) }));
jest.mock('@/store/useConfigStore', () => {
  // The store keeps the old config when a write fails and only sets `error`.
  const state = () => ({ config: {}, error: mockError, updateConfig: mockUpdateConfig });
  const useConfigStore = (selector: (value: unknown) => unknown) => selector(state());
  useConfigStore.getState = state;
  return { useConfigStore };
});

import SpeechPromptScreen from '../SpeechPromptScreen';

const writeAndSave = () => {
  render(<SpeechPromptScreen />);
  fireEvent.changeText(screen.getByLabelText('Speech prompt'), 'Sailing notes.');
  fireEvent.press(screen.getByText('Save Prompt'));
};

beforeEach(() => {
  jest.clearAllMocks();
  mockError = null;
});

it('saves the prompt and confirms it', async () => {
  writeAndSave();
  await waitFor(() => expect(mockHaptics).toHaveBeenCalledWith('success'));
  expect(mockUpdateConfig).toHaveBeenCalledWith({ speechPrompt: 'Sailing notes.' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps a prompt that failed to save, says so, and can try again', async () => {
  mockError = 'disk full';
  writeAndSave();
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(mockHaptics).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Sailing notes.')).toBeTruthy();
  fireEvent.press(screen.getByText('Save Prompt'));
  await waitFor(() => expect(mockUpdateConfig).toHaveBeenCalledTimes(2));
});
