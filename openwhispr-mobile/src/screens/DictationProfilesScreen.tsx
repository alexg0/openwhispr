import React, { useCallback, useState } from 'react';
import { Keyboard, Pressable, TextInput, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { SettingsScreen } from '@/components/ui/SettingsScreen';
import { SettingsSection } from '@/components/ui/SettingsSection';
import { SystemIcon } from '@/components/ui/SystemIcon';
import { useConfigStore } from '@/store/useConfigStore';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { AppFont } from '@/lib/fonts';
import { safeHaptics } from '@/lib/utils';
import { catalogModelConfig } from '@/services/providers/ProviderExecution';
import { LOCAL_MODEL_TITLES, type LocalModelKey } from '@/lib/localModelCatalog';
import {
  CUSTOM_PROFILE_ID,
  OUTPUT_PLACEHOLDER,
  TONE_PLACEHOLDER,
  cleanupOwnedKeys,
  REASONING_EFFORTS,
  getActiveDictationProfile,
  listDictationProfiles,
  validateCustomJson,
  speechJsonProblem,
  type DictationProfile,
  type SpeechChoice,
  type TextChoice,
  type ReasoningEffort,
  type StoredDictationProfiles,
  OFFLINE_PROFILE_ID,
  isDefaultProfileCleanupPrompt,
} from '@/lib/dictationProfiles';

const SPEECH_CHOICES: { label: string; choice: SpeechChoice }[] = [
  { label: 'Your setting', choice: { kind: 'settings' } },
  {
    label: 'OpenAI gpt-transcribe',
    choice: { kind: 'provider', providerId: 'openai', modelId: 'gpt-transcribe' },
  },
  ...(Object.keys(LOCAL_MODEL_TITLES) as LocalModelKey[]).map((modelId) => ({
    label: LOCAL_MODEL_TITLES[modelId],
    choice: { kind: 'local', modelId } as SpeechChoice,
  })),
];

const TEXT_CHOICES: { label: string; choice: TextChoice }[] = [
  { label: 'Your setting', choice: { kind: 'settings' } },
  {
    label: 'OpenAI gpt-6-luna',
    choice: { kind: 'provider', providerId: 'openai', modelId: 'gpt-6-luna' },
  },
  {
    label: 'Anthropic claude-haiku-5-5',
    choice: { kind: 'provider', providerId: 'anthropic', modelId: 'claude-haiku-5-5' },
  },
  {
    label: 'OpenRouter (model id)',
    choice: { kind: 'provider', providerId: 'openrouter', modelId: '' },
  },
  { label: 'Apple Intelligence', choice: { kind: 'apple' } },
  { label: 'No cleanup', choice: { kind: 'none' } },
];

function sameChoice(a: SpeechChoice | TextChoice, b: SpeechChoice | TextChoice): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// OpenRouter names its model in a field, so its chip matches on the provider alone.
function sameTextChoice(a: TextChoice, b: TextChoice): boolean {
  if (a.kind === 'provider' && b.kind === 'provider' && a.providerId === 'openrouter') {
    return b.providerId === 'openrouter';
  }
  return sameChoice(a, b);
}

// The adapter drops a temperature from a model that takes none, and the request writes its own
// max_tokens, thinking switch and reasoning effort over the custom JSON, so any of them typed there
// would be lost without a word: refuse them here.
function customJsonProblem(
  text: string | undefined,
  takesTemperature: boolean,
  appOwned: readonly string[],
): string | undefined {
  const parsed = validateCustomJson(text);
  if (!parsed.ok) return undefined;
  const owned = Object.keys(parsed.value).find((key) => appOwned.includes(key.toLowerCase()));
  if (!owned) return undefined;
  return !takesTemperature && owned.toLowerCase() === 'temperature'
    ? 'This model takes no temperature, so "temperature" can not be set here.'
    : `This request sets "${owned}" itself, so it can not be set here.`;
}

function describeChoice(profile: DictationProfile): string {
  const speech =
    profile.speech.kind === 'settings'
      ? 'your speech model'
      : profile.speech.kind === 'local'
        ? profile.speech.modelId
        : profile.speech.modelId;
  const text =
    profile.text.kind === 'settings'
      ? 'your cleanup model'
      : profile.text.kind === 'apple'
        ? isDefaultProfileCleanupPrompt(profile.cleanup.prompt)
          ? 'raw transcript (default cleanup)'
          : 'Apple Intelligence'
        : profile.text.kind === 'none'
          ? 'no cleanup'
          : profile.text.modelId;
  return `${speech} + ${text}${profile.fallbackTo ? ' · falls back to Offline' : ''}`;
}

export default function DictationProfilesScreen(): React.JSX.Element {
  const stored = useConfigStore((state) => state.config?.dictationProfiles);
  const cleanupSetting = useConfigStore((state) => state.config?.inference?.cleanup);
  const speechSetting = useConfigStore((state) => state.config?.inference?.dictation);
  const updateConfig = useConfigStore((state) => state.updateConfig);
  const keyboardHeight = useKeyboardHeight();
  const profiles = listDictationProfiles(stored);
  const active = getActiveDictationProfile(stored) ?? profiles.find((p) => p.id === 'custom');
  const [editingId, setEditingId] = useState<string>();
  const editing = profiles.find((profile) => profile.id === editingId);

  const [prompt, setPrompt] = useState('');
  const [temperature, setTemperature] = useState('');
  const [effort, setEffort] = useState<ReasoningEffort | undefined>();
  const [customJson, setCustomJson] = useState('');
  const [speechJson, setSpeechJson] = useState('');
  const [speechChoice, setSpeechChoice] = useState<SpeechChoice>({ kind: 'settings' });
  const [textChoice, setTextChoice] = useState<TextChoice>({ kind: 'settings' });
  // Offline never reaches a server, so it offers only on-device models.
  const offlineOnly = editingId === OFFLINE_PROFILE_ID;
  const speechChoices = offlineOnly
    ? SPEECH_CHOICES.filter((option) => option.choice.kind === 'local')
    : SPEECH_CHOICES;
  const textChoices = offlineOnly
    ? TEXT_CHOICES.filter(
        (option) => option.choice.kind === 'apple' || option.choice.kind === 'none',
      )
    : TEXT_CHOICES;
  const jsonCheck = validateCustomJson(customJson.trim() === '' ? undefined : customJson);
  const speechJsonCheck = validateCustomJson(speechJson.trim() === '' ? undefined : speechJson);
  const speechFieldProblem = speechJsonProblem(speechJson.trim() === '' ? undefined : speechJson);
  const temperatureValue = temperature.trim() === '' ? undefined : Number(temperature);
  const temperatureBad =
    temperatureValue !== undefined &&
    (!Number.isFinite(temperatureValue) || temperatureValue < 0 || temperatureValue > 2);

  // A prompt without ${output} would send the model no transcript, and an empty one is ignored.
  const promptBad = !prompt.trim() || !prompt.includes(OUTPUT_PLACEHOLDER);
  // Apple Intelligence takes none of the request options, and a profile without cleanup no prompt.
  // Cloud cleanup uses its own prompt and takes none of the profile's, so the editor stays out of
  // the way rather than saving values no request would carry.
  const settingsCleanupIsCloud =
    textChoice.kind === 'settings' && (cleanupSetting?.mode ?? 'openwhispr') === 'openwhispr';
  const hostedCleanup = textChoice.kind === 'provider';
  // The Anthropic Messages request carries neither a reasoning effort nor a temperature.
  const anthropicCleanup = textChoice.kind === 'provider' && textChoice.providerId === 'anthropic';
  const modelTakesTemperature =
    textChoice.kind !== 'provider' ||
    (!anthropicCleanup &&
      catalogModelConfig(textChoice.providerId, textChoice.modelId).supportsTemperature);
  const modelIdMissing = textChoice.kind === 'provider' && textChoice.modelId.trim() === '';
  const jsonFieldProblem = customJsonProblem(
    customJson.trim() === '' ? undefined : customJson,
    modelTakesTemperature,
    textChoice.kind !== 'provider'
      ? []
      : cleanupOwnedKeys({
          anthropic: anthropicCleanup,
          thinkingSwitch:
            anthropicCleanup &&
            catalogModelConfig(textChoice.providerId, textChoice.modelId).thinkingOff !== undefined,
          reasoningEffort: Boolean(effort),
          takesTemperature: modelTakesTemperature,
          ownTemperature: temperatureValue !== undefined,
        }),
  );
  const editableCleanup =
    editing !== undefined && textChoice.kind !== 'none' && !settingsCleanupIsCloud;
  // Request options only reach a hosted provider: a local model takes none, and the saved speech
  // setting passes them on only while it names a provider (OpenWhispr Cloud drops them).
  const hostedSpeech =
    speechChoice.kind === 'provider' ||
    (speechChoice.kind === 'settings' && speechSetting?.mode === 'providers');
  const invalid =
    (hostedCleanup && (!jsonCheck.ok || jsonFieldProblem !== undefined)) ||
    (hostedCleanup && modelIdMissing) ||
    (hostedSpeech && (!speechJsonCheck.ok || speechFieldProblem !== undefined)) ||
    (hostedCleanup && modelTakesTemperature && temperatureBad) ||
    (editableCleanup && promptBad);

  const persist = useCallback(
    async (next: StoredDictationProfiles) => {
      await updateConfig({ dictationProfiles: next });
    },
    [updateConfig],
  );

  const choose = useCallback(
    async (id: string) => {
      safeHaptics('light');
      await persist({ activeId: id, profiles: stored?.profiles ?? [] });
    },
    [persist, stored],
  );

  const startEditing = (profile: DictationProfile): void => {
    setEditingId(profile.id);
    setPrompt(profile.cleanup.prompt ?? '');
    setTemperature(
      profile.cleanup.temperature === undefined ? '' : String(profile.cleanup.temperature),
    );
    setEffort(profile.cleanup.reasoningEffort);
    setCustomJson(profile.cleanup.customJson ?? '');
    setSpeechJson(profile.speechOptions?.customJson ?? '');
    setSpeechChoice(profile.speech);
    setTextChoice(profile.text);
  };

  const save = async (): Promise<void> => {
    if (!editing || invalid) return;
    Keyboard.dismiss();
    const editingBase: DictationProfile = { ...editing, speechOptions: undefined };
    const updated: DictationProfile = {
      ...editingBase,
      speech: speechChoice,
      text: textChoice,
      ...(hostedSpeech && speechJson.trim() ? { speechOptions: { customJson: speechJson } } : {}),
      cleanup: {
        ...(editableCleanup && prompt.trim() ? { prompt } : {}),
        ...(hostedCleanup && !anthropicCleanup && effort ? { reasoningEffort: effort } : {}),
        ...(hostedCleanup && modelTakesTemperature && temperatureValue !== undefined
          ? { temperature: temperatureValue }
          : {}),
        ...(hostedCleanup && customJson.trim() ? { customJson } : {}),
      },
    };
    const others = (stored?.profiles ?? []).filter((profile) => profile.id !== updated.id);
    await persist({
      activeId: stored?.activeId ?? active?.id ?? CUSTOM_PROFILE_ID,
      profiles: [...others, updated],
    });
    safeHaptics('success');
    setEditingId(undefined);
  };

  const resetBuiltIn = async (): Promise<void> => {
    if (!editing) return;
    await persist({
      activeId: stored?.activeId ?? CUSTOM_PROFILE_ID,
      profiles: (stored?.profiles ?? []).filter((profile) => profile.id !== editing.id),
    });
    setEditingId(undefined);
  };

  return (
    <SettingsScreen
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingBottom: keyboardHeight + 40 }}
    >
      <View className="mx-4 mb-2 px-4">
        <Text className="text-[13px] text-secondaryLabel">
          A profile pairs a speech model with a cleanup model and its prompt. Custom keeps today's
          AI Models settings. Profiles apply to dictation in the app and in the keyboard.
        </Text>
      </View>
      <SettingsSection title="Profile">
        {profiles.map((profile) => (
          <View key={profile.id} className="flex-row items-center px-4 py-3">
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: active?.id === profile.id }}
              onPress={() => choose(profile.id)}
              className="min-w-0 flex-1"
            >
              <Text className="text-[17px] text-label">{profile.name}</Text>
              <Text className="text-[13px] text-secondaryLabel">{describeChoice(profile)}</Text>
            </Pressable>
            {active?.id === profile.id ? (
              <SystemIcon name="checkmark" mdName="Check" size={18} color="systemBlue" />
            ) : null}
            {profile.id !== CUSTOM_PROFILE_ID ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Edit ${profile.name}`}
                onPress={() => startEditing(profile)}
                hitSlop={8}
                className="ml-3"
              >
                <Text className="text-[15px] text-brand">Edit</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
      </SettingsSection>

      {editing ? (
        <SettingsSection title={`Models · ${editing.name}`}>
          <View className="gap-3 px-4 py-3">
            <Text className="text-[13px] text-secondaryLabel">Speech model</Text>
            <View className="flex-row flex-wrap gap-2">
              {speechChoices.map((option) => (
                <Pressable
                  key={option.label}
                  accessibilityRole="button"
                  accessibilityLabel={`Speech model ${option.label}`}
                  accessibilityState={{ selected: sameChoice(speechChoice, option.choice) }}
                  onPress={() => setSpeechChoice(option.choice)}
                  className={
                    'rounded-full px-3 py-1 ' +
                    (sameChoice(speechChoice, option.choice) ? 'bg-brand' : 'bg-tertiarySystemFill')
                  }
                >
                  <Text
                    className={
                      sameChoice(speechChoice, option.choice) ? 'text-white' : 'text-label'
                    }
                  >
                    {option.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {hostedSpeech ? (
              <>
                <TextInput
                  accessibilityLabel="Speech custom JSON"
                  placeholder='Speech request JSON, e.g. {"temperature": 0}'
                  value={speechJson}
                  onChangeText={setSpeechJson}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="min-h-[44px] text-[15px] text-label"
                  style={{ fontFamily: AppFont.regular }}
                />
                {!speechJsonCheck.ok ? (
                  <Text className="text-[13px] text-systemRed">That JSON can't be used here.</Text>
                ) : speechFieldProblem ? (
                  <Text className="text-[13px] text-systemRed">{speechFieldProblem}</Text>
                ) : null}
              </>
            ) : null}
            <Text className="text-[13px] text-secondaryLabel">Cleanup model</Text>
            <View className="flex-row flex-wrap gap-2">
              {textChoices.map((option) => (
                <Pressable
                  key={option.label}
                  accessibilityRole="button"
                  accessibilityLabel={`Cleanup model ${option.label}`}
                  accessibilityState={{ selected: sameTextChoice(textChoice, option.choice) }}
                  onPress={() => setTextChoice(option.choice)}
                  className={
                    'rounded-full px-3 py-1 ' +
                    (sameTextChoice(textChoice, option.choice)
                      ? 'bg-brand'
                      : 'bg-tertiarySystemFill')
                  }
                >
                  <Text
                    className={
                      sameTextChoice(textChoice, option.choice) ? 'text-white' : 'text-label'
                    }
                  >
                    {option.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {textChoice.kind === 'provider' && textChoice.providerId === 'openrouter' ? (
              <TextInput
                accessibilityLabel="OpenRouter model id"
                placeholder="Model id, e.g. vendor/model-name"
                value={textChoice.modelId}
                onChangeText={(modelId) =>
                  setTextChoice({ kind: 'provider', providerId: 'openrouter', modelId })
                }
                autoCapitalize="none"
                autoCorrect={false}
                className="text-[15px] text-label"
              />
            ) : null}
            {textChoice.kind === 'none' ? (
              <Text className="text-[13px] text-secondaryLabel">
                This profile runs no cleanup, so there is nothing to edit.
              </Text>
            ) : settingsCleanupIsCloud ? (
              <Text className="text-[13px] text-secondaryLabel">
                Your AI Models setting uses OpenWhispr Cloud cleanup, which keeps its own prompt.
                Pick a model above to edit the prompt.
              </Text>
            ) : null}
            {editableCleanup ? (
              <>
                <TextInput
                  accessibilityLabel="Cleanup prompt"
                  value={prompt}
                  onChangeText={setPrompt}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="min-h-[160px] text-[15px] leading-[22px] text-label"
                  style={{ fontFamily: AppFont.regular }}
                />
                <Text className="text-[13px] text-secondaryLabel">
                  {'${output}'} is replaced by the transcript; the whole prompt is sent as one
                  message.
                </Text>
                <Text className="text-[13px] text-secondaryLabel">
                  {textChoice.kind === 'provider' ||
                  (textChoice.kind === 'settings' && cleanupSetting?.mode === 'providers')
                    ? prompt.includes(TONE_PLACEHOLDER)
                      ? `The selected keyboard tone is inserted at ${TONE_PLACEHOLDER}.`
                      : `A non-default keyboard tone is appended to the prompt because ${TONE_PLACEHOLDER} is missing.`
                    : 'On-device cleanup does not use keyboard tone.'}
                </Text>
                {promptBad ? (
                  <Text className="text-[13px] text-systemRed">
                    The prompt must include {'${output}'}.
                  </Text>
                ) : null}
                {hostedCleanup ? (
                  <>
                    {anthropicCleanup ? (
                      <Text className="text-[13px] text-secondaryLabel">
                        Anthropic takes no reasoning effort or temperature here.
                      </Text>
                    ) : null}
                    {!anthropicCleanup ? (
                      <View className="flex-row flex-wrap gap-2">
                        {REASONING_EFFORTS.map((level) => (
                          <Pressable
                            key={level}
                            accessibilityRole="button"
                            accessibilityState={{ selected: effort === level }}
                            onPress={() => setEffort(effort === level ? undefined : level)}
                            className={
                              'rounded-full px-3 py-1 ' +
                              (effort === level ? 'bg-brand' : 'bg-tertiarySystemFill')
                            }
                          >
                            <Text className={effort === level ? 'text-white' : 'text-label'}>
                              {level}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    ) : null}
                    {modelTakesTemperature ? (
                      <>
                        <TextInput
                          accessibilityLabel="Temperature"
                          placeholder="Temperature (0–2, optional)"
                          value={temperature}
                          onChangeText={setTemperature}
                          keyboardType="numbers-and-punctuation"
                          className="text-[15px] text-label"
                        />
                        {temperatureBad ? (
                          <Text className="text-[13px] text-systemRed">
                            Use a number from 0 to 2.
                          </Text>
                        ) : null}
                      </>
                    ) : (
                      <Text className="text-[13px] text-secondaryLabel">
                        This model takes no temperature.
                      </Text>
                    )}
                    <TextInput
                      accessibilityLabel="Custom JSON"
                      placeholder='Custom JSON, e.g. {"top_p": 0.9}'
                      value={customJson}
                      onChangeText={setCustomJson}
                      multiline
                      autoCapitalize="none"
                      autoCorrect={false}
                      className="min-h-[60px] text-[15px] text-label"
                      style={{ fontFamily: AppFont.regular }}
                    />
                    {!jsonCheck.ok ? (
                      <Text className="text-[13px] text-systemRed">
                        That JSON can't be used here.
                      </Text>
                    ) : jsonFieldProblem ? (
                      <Text className="text-[13px] text-systemRed">{jsonFieldProblem}</Text>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            <Pressable
              onPress={save}
              disabled={invalid}
              className={
                'items-center rounded-[10px] py-3 ' + (!invalid ? 'bg-brand' : 'bg-brand/30')
              }
            >
              <Text className="text-[15px] font-semibold text-white">Save Profile</Text>
            </Pressable>
            <Pressable onPress={resetBuiltIn} className="items-center py-2">
              <Text className="text-[15px] text-systemRed">Reset to Default</Text>
            </Pressable>
          </View>
        </SettingsSection>
      ) : null}
    </SettingsScreen>
  );
}
