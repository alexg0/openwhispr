// Goal: pick any set of dictation languages with a preferred one, and see which models handle each.
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockUpdateConfig = jest.fn();
let mockConfig: Record<string, unknown> = {};
let mockError: string | null = null;

// nativewind's cssInterop breaks jest's transform; same stub the other screen suites use.
jest.mock('@/components/ui/Text', () => ({ Text: require('react-native').Text }));
jest.mock('@/components/ui/SystemIcon', () => ({ SystemIcon: () => null }));
jest.mock('expo-router/react-navigation', () => ({ useHeaderHeight: () => 0 }));
jest.mock('@/store/useConfigStore', () => {
  const state = () => ({ config: mockConfig, error: mockError, updateConfig: mockUpdateConfig });
  const useConfigStore = (selector: (value: unknown) => unknown) => selector(state());
  useConfigStore.getState = state;
  return { useConfigStore };
});

import TranscriptionLanguageScreen from '../TranscriptionLanguageScreen';

const saved = () => mockUpdateConfig.mock.calls.at(-1)?.[0];
const search = (text: string) =>
  fireEvent.changeText(screen.getByPlaceholderText('Search languages'), text);

// A press saves asynchronously; act lets the save settle.
const press = (element: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    fireEvent.press(element);
  });

describe('TranscriptionLanguageScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockError = null;
    mockConfig = { preferredLanguage: 'ru', dictationLanguages: ['ru'] };
  });

  it('adds a second language and keeps the first one preferred', async () => {
    render(<TranscriptionLanguageScreen />);
    search('English (US)');
    await press(screen.getByText('English (US)'));
    // `languages`, the onboarding answer the assistant reads, is not written.
    expect(saved()).toEqual({ dictationLanguages: ['ru', 'en-US'], preferredLanguage: 'ru' });
  });

  it('moves the preference to another picked language', async () => {
    mockConfig = { preferredLanguage: 'ru', dictationLanguages: ['ru', 'de'] };
    render(<TranscriptionLanguageScreen />);
    await press(screen.getByLabelText('Prefer German'));
    expect(saved()).toEqual({ dictationLanguages: ['de', 'ru'], preferredLanguage: 'de' });
  });

  it('clears the set with Auto-detect', async () => {
    render(<TranscriptionLanguageScreen />);
    search('Auto');
    await press(screen.getByText('Auto-detect'));
    expect(saved()).toEqual({ dictationLanguages: [], preferredLanguage: 'auto' });
  });

  it('names the on-device models that handle each picked language', () => {
    mockConfig = { preferredLanguage: 'ru', dictationLanguages: ['ru', 'he', 'mt'] };
    render(<TranscriptionLanguageScreen />);
    expect(
      screen.getByText('On this device: OpenWhispr Ribbon 1, Parakeet v3, Whisper base'),
    ).toBeTruthy();
    expect(screen.getByText('On this device: Whisper base')).toBeTruthy();
  });

  // Goal: each picked language shows which speech models handle it, from published lists only.
  it('names hosted support only where a published list covers the language', () => {
    mockConfig = { dictationLanguages: ['ru', 'mt'] };
    render(<TranscriptionLanguageScreen />);
    expect(screen.getByText('Hosted: whisper-1, others unknown')).toBeTruthy();
    expect(screen.getByText('Hosted: unknown')).toBeTruthy();
    expect(screen.getByText('On this device: OpenWhispr Ribbon 1, Parakeet v3')).toBeTruthy();
  });

  // Onboarding can save a bare 'en', which the list below does not offer.
  it('removes a saved language the list lacks and keeps the others', async () => {
    mockConfig = { dictationLanguages: ['ru', 'en', 'de'] };
    render(<TranscriptionLanguageScreen />);
    await press(screen.getByLabelText('Remove English'));
    expect(saved()).toEqual({ dictationLanguages: ['ru', 'de'], preferredLanguage: 'ru' });
  });

  it('says a failed save is not saved and retries the same set', async () => {
    mockError = 'disk full';
    render(<TranscriptionLanguageScreen />);
    await press(screen.getByLabelText('Remove Russian'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    mockError = null;
    await press(screen.getByText('Retry'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(mockUpdateConfig.mock.calls).toEqual([
      [{ dictationLanguages: [], preferredLanguage: 'auto' }],
      [{ dictationLanguages: [], preferredLanguage: 'auto' }],
    ]);
  });
});
