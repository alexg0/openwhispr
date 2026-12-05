// Goal: pick any set of dictation languages with a preferred one, and see which models handle each.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockUpdateConfig = jest.fn();
let mockConfig: Record<string, unknown> = {};

// nativewind's cssInterop breaks jest's transform; same stub the other screen suites use.
jest.mock('@/components/ui/Text', () => ({ Text: require('react-native').Text }));
jest.mock('@/components/ui/SystemIcon', () => ({ SystemIcon: () => null }));
jest.mock('expo-router/react-navigation', () => ({ useHeaderHeight: () => 0 }));
jest.mock('@/store/useConfigStore', () => {
  const state = () => ({ config: mockConfig, updateConfig: mockUpdateConfig });
  const useConfigStore = (selector: (value: unknown) => unknown) => selector(state());
  useConfigStore.getState = state;
  return { useConfigStore };
});

import TranscriptionLanguageScreen from '../TranscriptionLanguageScreen';

const saved = () => mockUpdateConfig.mock.calls.at(-1)?.[0];
const search = (text: string) =>
  fireEvent.changeText(screen.getByPlaceholderText('Search languages'), text);

describe('TranscriptionLanguageScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfig = { preferredLanguage: 'ru', languages: ['ru'], languagesPicked: true };
  });

  it('adds a second language and keeps the first one preferred', () => {
    render(<TranscriptionLanguageScreen />);
    search('English (US)');
    fireEvent.press(screen.getByText('English (US)'));
    expect(saved()).toEqual({
      languages: ['ru', 'en-US'],
      preferredLanguage: 'ru',
      languagesPicked: true,
    });
  });

  it('moves the preference to another picked language', () => {
    mockConfig = { preferredLanguage: 'ru', languages: ['ru', 'de'], languagesPicked: true };
    render(<TranscriptionLanguageScreen />);
    fireEvent.press(screen.getByLabelText('Prefer German'));
    expect(saved()).toMatchObject({ languages: ['de', 'ru'], preferredLanguage: 'de' });
  });

  it('clears the set with Auto-detect', () => {
    render(<TranscriptionLanguageScreen />);
    search('Auto');
    fireEvent.press(screen.getByText('Auto-detect'));
    expect(saved()).toEqual({ languages: [], preferredLanguage: 'auto', languagesPicked: true });
  });

  it('names the on-device models that handle each picked language', () => {
    mockConfig = { preferredLanguage: 'ru', languages: ['ru', 'he'], languagesPicked: true };
    render(<TranscriptionLanguageScreen />);
    expect(screen.getByText('On this device: Parakeet v3, Whisper base')).toBeTruthy();
    expect(screen.getByText('On this device: Whisper base')).toBeTruthy();
  });
});
