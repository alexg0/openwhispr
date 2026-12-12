import React from 'react';
import { Alert, Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockToggles: Record<string, jest.Mock> = {};
let mockConfig: Record<string, unknown> | null = null;

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: () => {} }));
jest.mock('@/lib/keyboardTranslationSync', () => ({
  keyboardCanTranslate: () => true,
  reconcileKeyboardTranslationFromAppGroup: async () => {},
}));
jest.mock('@/components/ui/Text', () => ({ Text: require('react-native').Text }));
jest.mock('@/components/ui/SystemIcon', () => ({ SystemIcon: () => null }));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: (selector: (state: unknown) => unknown) => selector({ config: mockConfig }),
}));
jest.mock('@/hooks/useConfigToggle', () => ({
  useConfigToggle: (key: string) => (mockToggles[key] ??= jest.fn()),
}));
jest.mock('@react-native-menu/menu', () =>
  require('../../components/notes/__tests__/menuViewMock'),
);
jest.mock('../../../modules/app-group-storage/src', () => ({
  AppGroupStorage: {
    setItem: jest.fn(),
    getItem: jest.fn(() => null),
    armWarmMic: jest.fn(),
    refreshWarmMicTimer: jest.fn(),
    removeItem: jest.fn(),
    supportsKeyboardDirectDictation: true,
    supportsKeyboardDirectPauseAudio: true,
    supportsKeyboardDirectOpenAI: false,
    supportsWarmMicSettings: true,
  },
}));
jest.mock('../../../modules/live-activity/src', () => ({
  LiveActivity: { isDictationModeEnabled: () => false, setDictationMode: jest.fn() },
}));

import { AppGroupStorage } from '../../../modules/app-group-storage/src';
import KeyboardSettingsScreen from '../KeyboardSettingsScreen';

describe('KeyboardSettingsScreen — dictate without opening the app', () => {
  const originalOS = Platform.OS;
  const originalVersion = Object.getOwnPropertyDescriptor(Platform, 'Version');
  function setIOSVersion(version: string): void {
    Object.defineProperty(Platform, 'Version', { configurable: true, value: version });
  }
  beforeEach(() => {
    Platform.OS = 'ios';
    setIOSVersion('26.1');
  });
  afterEach(() => {
    Platform.OS = originalOS;
    AppGroupStorage.supportsKeyboardDirectDictation = true;
    AppGroupStorage.supportsKeyboardDirectPauseAudio = true;
    AppGroupStorage.supportsKeyboardDirectOpenAI = false;
    AppGroupStorage.supportsWarmMicSettings = true;
    mockConfig = null;
    Object.values(mockToggles).forEach((toggle) => toggle.mockClear());
    jest.restoreAllMocks();
    if (originalVersion) Object.defineProperty(Platform, 'Version', originalVersion);
  });

  it('shows the switch on iOS, on by default, and saves it when turned off', () => {
    render(<KeyboardSettingsScreen />);
    expect(screen.getByText('Dictate in place')).toBeTruthy();
    expect(
      screen.getByText('Beta. Records in the keyboard instead of switching to the app.'),
    ).toBeTruthy();
    const toggle = screen.getByLabelText('Dictate in place');
    expect(toggle.props.value).toBe(true);
    fireEvent(toggle, 'valueChange', false);
    expect(mockToggles.keyboardDirectDictation).toHaveBeenCalledWith(false);
  });

  it('stays off for someone who turned it off', () => {
    mockConfig = { defaultMode: 'cloud', keyboardDirectDictation: false };
    render(<KeyboardSettingsScreen />);
    expect(screen.getByLabelText('Dictate in place').props.value).toBe(false);
  });

  // Intent (captain): one pause switch for dictation on every route, off by default.
  it('offers one dictation pause switch, off by default, saved for every recorder', () => {
    const store: Record<string, string> = {};
    jest.mocked(AppGroupStorage.getItem).mockImplementation((key) => store[key] ?? null);
    jest.mocked(AppGroupStorage.setItem).mockImplementation((key, value) => {
      store[key] = value;
      return true;
    });
    render(<KeyboardSettingsScreen />);
    expect(screen.getAllByLabelText('Pause audio when dictating')).toHaveLength(1);
    expect(screen.queryByLabelText('Pause audio to dictate')).toBeNull();
    const toggle = screen.getByLabelText('Pause audio when dictating');
    expect(toggle.props.value).toBe(false);
    fireEvent(toggle, 'valueChange', true);
    expect(store.pause_other_audio).toBe('1');
  });

  it('explains when the app still opens behind the help button', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<KeyboardSettingsScreen />);
    fireEvent.press(screen.getByLabelText('When OpenWhispr still opens'));
    expect(alert).toHaveBeenCalledWith(
      'When OpenWhispr still opens',
      expect.stringContaining('Bring Your Own Key, Whisper, a custom cleanup prompt in Local Mode'),
    );
    expect(alert.mock.calls[0][1]).toContain(
      'dictation and the voice assistant both use OpenWhispr Cloud',
    );
    expect(alert.mock.calls[0][1]).toContain('unless Pause audio when dictating is on');
    expect(alert.mock.calls[0][1]).toContain('records a meeting');
  });

  it('says an OpenAI key works in the keyboard on a build that runs it', () => {
    AppGroupStorage.supportsKeyboardDirectOpenAI = true;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<KeyboardSettingsScreen />);
    fireEvent.press(screen.getByLabelText('When OpenWhispr still opens'));
    expect(alert.mock.calls[0][1]).toContain(
      'when cleanup also uses that key, uses Apple Intelligence or is off',
    );
    expect(alert.mock.calls[0][1]).toContain(
      'The assistant, translation, custom styles and style language overrides use the app.',
    );
    expect(alert.mock.calls[0][1]).toContain(
      'still opens for other providers, Local Mode Whisper, a custom cleanup prompt in Local Mode',
    );
    expect(alert.mock.calls[0][1]).not.toContain('Bring Your Own Key');
  });

  // A same-runtime update can leave the keyboard on a build that only reads the shared snapshot
  // field, so the one switch stays editable there and still covers the assistant.
  it('keeps the older shared pause switch, calling its config toggle, on a build without warm-mic settings', () => {
    AppGroupStorage.supportsWarmMicSettings = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<KeyboardSettingsScreen />);
    expect(screen.queryByLabelText('Pause audio when dictating')).toBeNull();
    const toggle = screen.getByLabelText('Pause audio to dictate');
    expect(toggle.props.value).toBe(true);
    fireEvent(toggle, 'valueChange', false);
    expect(mockToggles.keyboardDirectPauseAudio).toHaveBeenCalledWith(false);
    fireEvent.press(screen.getByLabelText('When OpenWhispr still opens'));
    expect(alert.mock.calls[0][1]).toContain('unless Pause audio to dictate is on');
  });

  it('shows no pause switch and omits it from the help alert on a build that reads neither', () => {
    AppGroupStorage.supportsWarmMicSettings = false;
>>>>>>> 6f967de0 (feat(mobile): set how long the mic stays open and pause other audio while dictating)
    AppGroupStorage.supportsKeyboardDirectPauseAudio = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<KeyboardSettingsScreen />);
    expect(screen.getByText('Dictate in place')).toBeTruthy();
    expect(screen.queryByLabelText('Pause audio when dictating')).toBeNull();
    expect(screen.queryByLabelText('Pause audio to dictate')).toBeNull();
    fireEvent.press(screen.getByLabelText('When OpenWhispr still opens'));
    expect(alert.mock.calls[0][1]).not.toContain('Pause audio');
    expect(alert.mock.calls[0][1]).toContain('records a meeting');
  });

  it('keeps the switch hidden after an OTA update to an older native build on iOS 26', () => {
    AppGroupStorage.supportsKeyboardDirectDictation = false;
    render(<KeyboardSettingsScreen />);
    expect(screen.queryByText('Dictate in place')).toBeNull();
  });

  it('keeps the containing-app handoff on iOS 18', () => {
    setIOSVersion('18.7');
    render(<KeyboardSettingsScreen />);
    expect(screen.queryByText('Dictate in place')).toBeNull();
  });

  it('is not offered off iOS', () => {
    Platform.OS = 'android';
    render(<KeyboardSettingsScreen />);
    expect(screen.queryByText('Dictate in place')).toBeNull();
  });
});

describe('KeyboardSettingsScreen — keyboard sections', () => {
  it('groups setup, dictation and typing under their own headings', () => {
    Platform.OS = 'ios';
    render(<KeyboardSettingsScreen />);
    expect(screen.getByText('Setup')).toBeTruthy();
    expect(screen.getByText('Dictation')).toBeTruthy();
    expect(screen.getByText('Typing')).toBeTruthy();
  });
});

// Intent: mic time, a separate Bluetooth time and pausing other audio are the user's own settings;
// the App Group keys are what the native recorder and the keyboard read.
describe('KeyboardSettingsScreen — microphone and audio', () => {
  const originalOS = Platform.OS;
  const store: Record<string, string> = {};
  beforeEach(() => {
    Platform.OS = 'ios';
    Object.keys(store).forEach((key) => delete store[key]);
    jest.mocked(AppGroupStorage.getItem).mockImplementation((key) => store[key] ?? null);
    jest.mocked(AppGroupStorage.setItem).mockImplementation((key, value) => {
      store[key] = value;
      return true;
    });
    jest.mocked(AppGroupStorage.armWarmMic).mockClear();
    jest.mocked(AppGroupStorage.refreshWarmMicTimer).mockClear();
  });
  afterEach(() => {
    Platform.OS = originalOS;
    AppGroupStorage.supportsWarmMicSettings = true;
  });

  // Intent: an over-the-air update on an older build offers nothing that build can't honour.
  it('hides the settings on a native build without them', () => {
    AppGroupStorage.supportsWarmMicSettings = false;
    render(<KeyboardSettingsScreen />);
    expect(screen.queryByText('Microphone and audio')).toBeNull();
  });

  it('starts at 10 minutes, 1 minute for Bluetooth audio, and no pausing', () => {
    render(<KeyboardSettingsScreen />);
    expect(screen.getByLabelText('Mic stays open: 10 minutes')).toBeTruthy();
    expect(screen.getByLabelText('With Bluetooth audio: 1 minute')).toBeTruthy();
    expect(screen.getByLabelText('Pause audio when dictating').props.value).toBe(false);
  });

  it('saves each choice for the recorder and shows it again later', () => {
    const view = render(<KeyboardSettingsScreen />);
    fireEvent.press(screen.getByTestId('menu-1800'));
    fireEvent.press(screen.getByTestId('menu-same'));
    fireEvent(screen.getByLabelText('Pause audio when dictating'), 'valueChange', true);
    expect(store).toMatchObject({
      warm_mic_seconds: '1800',
      warm_mic_bluetooth_seconds: 'same',
      pause_other_audio: '1',
    });
    view.unmount();

    render(<KeyboardSettingsScreen />);
    expect(screen.getByLabelText('Mic stays open: 30 minutes')).toBeTruthy();
    expect(screen.getByLabelText('With Bluetooth audio: Same as mic')).toBeTruthy();
    expect(screen.getByLabelText('Pause audio when dictating').props.value).toBe(true);
  });

  // Intent: a settings write may close or retime an open mic but never open one.
  it('asks only for an open mic to be retimed when the mic time is saved', () => {
    render(<KeyboardSettingsScreen />);
    // The first "Right after" belongs to the mic time menu.
    fireEvent.press(screen.getAllByTestId('menu-0')[0]);
    expect(store.warm_mic_seconds).toBe('0');
    expect(AppGroupStorage.refreshWarmMicTimer).toHaveBeenCalledTimes(1);
    expect(AppGroupStorage.armWarmMic).not.toHaveBeenCalled();
  });

  // Intent: the screen shows what the recorder will use, so a failed write must not appear saved.
  it('keeps the saved choices and says so when a write fails', () => {
    jest.mocked(AppGroupStorage.setItem).mockReturnValue(false);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<KeyboardSettingsScreen />);
    fireEvent.press(screen.getByTestId('menu-1800'));
    fireEvent.press(screen.getByTestId('menu-same'));
    fireEvent(screen.getByLabelText('Pause audio when dictating'), 'valueChange', true);
    expect(screen.getByLabelText('Mic stays open: 10 minutes')).toBeTruthy();
    expect(screen.getByLabelText('With Bluetooth audio: 1 minute')).toBeTruthy();
    expect(screen.getByLabelText('Pause audio when dictating').props.value).toBe(false);
    expect(alert).toHaveBeenCalledTimes(3);
    expect(AppGroupStorage.refreshWarmMicTimer).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});
