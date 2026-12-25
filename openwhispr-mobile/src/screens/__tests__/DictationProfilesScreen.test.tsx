import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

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

// Intent (OPEN-84): explain the rule that applies to the effective cleanup route.
it('updates the tone guidance for markers and on-device cleanup', () => {
  mockConfig = {
    dictationProfiles: { activeId: 'online', profiles: [] },
    inference: { cleanup: { mode: 'providers', providerId: 'openai', modelId: 'gpt-6-luna' } },
  };
  render(<DictationProfilesScreen />);
  fireEvent.press(screen.getByLabelText('Edit Online'));
  expect(
    screen.getByText(
      'A non-default keyboard tone is appended to the prompt because ${tone} is missing.',
    ),
  ).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('Cleanup prompt'), 'Text: ${output} ${tone}');
  expect(screen.getByText('The selected keyboard tone is inserted at ${tone}.')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('Cleanup model Your setting'));
  expect(screen.getByText('The selected keyboard tone is inserted at ${tone}.')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('Cleanup model Apple Intelligence'));
  expect(screen.getByText('On-device cleanup does not use keyboard tone.')).toBeTruthy();
});

describe('DictationProfilesScreen — options a route can carry', () => {
  it('offers no temperature for a model that takes none', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    expect(screen.getByLabelText('Cleanup model OpenAI gpt-6-luna')).toBeTruthy();
    expect(screen.queryByLabelText('Temperature')).toBeNull();
  });

  it('refuses speech JSON the form upload would drop', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.changeText(
      screen.getByLabelText('Speech custom JSON'),
      '{"timestamp_granularities": ["word"]}',
    );
    expect(
      screen.getByText(/"timestamp_granularities" must be a text, number or true\/false value/),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('leaves the prompt alone while the cleanup setting is OpenWhispr Cloud', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Your setting'));
    expect(screen.queryByLabelText('Cleanup prompt')).toBeNull();
    expect(screen.getByText(/keeps its own prompt/)).toBeTruthy();
  });

  it('shows the prompt once the cleanup setting is a model the request can carry', () => {
    mockConfig = {
      dictationProfiles: { activeId: 'online', profiles: [] },
      inference: { cleanup: { mode: 'providers', providerId: 'openai', modelId: 'gpt-6-luna' } },
    };
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Your setting'));
    expect(screen.getByLabelText('Cleanup prompt')).toBeTruthy();
  });
});

describe('DictationProfilesScreen — providers and what they carry', () => {
  it('offers Anthropic and OpenRouter for cleanup and saves an OpenRouter model id', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    expect(screen.getByLabelText('Cleanup model Anthropic claude-haiku-5-5')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Cleanup model OpenRouter (model id)'));
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByLabelText('OpenRouter model id'), 'vendor/model-a');
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(savedProfile()).toMatchObject({
      text: { kind: 'provider', providerId: 'openrouter', modelId: 'vendor/model-a' },
    });
  });

  it('offers Anthropic neither a reasoning effort nor a temperature', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Anthropic claude-haiku-5-5'));
    expect(screen.queryByLabelText('Temperature')).toBeNull();
    expect(screen.queryByText('none')).toBeNull();
    expect(screen.getByText(/Anthropic takes no reasoning effort or temperature/)).toBeTruthy();
  });

  it('refuses a temperature typed into the cleanup JSON of a model that takes none', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.changeText(screen.getByLabelText('Custom JSON'), '{"Temperature": 0.7}');
    expect(screen.getByText(/takes no temperature, so "temperature" can not be set/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('shows no speech JSON for Your setting while the speech setting is OpenWhispr Cloud', () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Speech model Your setting'));
    expect(screen.queryByLabelText('Speech custom JSON')).toBeNull();
  });

  it('shows speech JSON for Your setting once the speech setting names a provider', () => {
    mockConfig = {
      dictationProfiles: { activeId: 'online', profiles: [] },
      inference: {
        dictation: { mode: 'providers', providerId: 'openai', modelId: 'gpt-transcribe' },
      },
    };
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Speech model Your setting'));
    expect(screen.getByLabelText('Speech custom JSON')).toBeTruthy();
  });
});

describe('DictationProfilesScreen — fields the request sets itself', () => {
  it('refuses max_tokens in the cleanup JSON of an Anthropic model', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Anthropic claude-haiku-5-5'));
    fireEvent.changeText(screen.getByLabelText('Custom JSON'), '{"max_tokens": 50}');
    expect(screen.getByText(/This request sets "max_tokens" itself/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('refuses reasoning_effort in the cleanup JSON of an Anthropic model', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Anthropic claude-haiku-5-5'));
    fireEvent.changeText(screen.getByLabelText('Custom JSON'), '{"Reasoning_Effort": "high"}');
    expect(screen.getByText(/This request sets "Reasoning_Effort" itself/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('refuses a thinking switch for a Claude model whose request sets its own', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model Anthropic claude-haiku-5-5'));
    fireEvent.changeText(screen.getByLabelText('Custom JSON'), '{"thinking": {"type": "enabled"}}');
    expect(screen.getByText(/This request sets "thinking" itself/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('refuses a JSON temperature while the profile sets its own', async () => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.press(screen.getByLabelText('Cleanup model OpenRouter (model id)'));
    fireEvent.changeText(screen.getByLabelText('OpenRouter model id'), 'vendor/model-a');
    fireEvent.changeText(screen.getByLabelText('Temperature'), '0.3');
    fireEvent.changeText(screen.getByLabelText('Custom JSON'), '{"Temperature": 0.9}');
    expect(screen.getByText(/This request sets "Temperature" itself/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it.each(['language', 'prompt', 'languages[]'])('refuses %s in the speech JSON', async (key) => {
    render(<DictationProfilesScreen />);
    fireEvent.press(screen.getByLabelText('Edit Online'));
    fireEvent.changeText(screen.getByLabelText('Speech custom JSON'), `{"${key}": "x"}`);
    expect(
      screen.getByText(`"${key}" is set by the app for every request and can not be changed here.`),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Save Profile'));
    });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });
});

describe('DictationProfilesScreen — scope', () => {
  it('tells the user the profile applies to the app and the keyboard', () => {
    render(<DictationProfilesScreen />);
    expect(screen.getByText(/apply to dictation in the app and in the keyboard/)).toBeTruthy();
    expect(screen.queryByText(/keyboard keeps using your AI Models settings/)).toBeNull();
  });
});
