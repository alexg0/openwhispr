import React, { useCallback, useState } from 'react';
import { Alert, Platform, Pressable } from 'react-native';
import { MenuView } from '@react-native-menu/menu';
import { router, useFocusEffect } from 'expo-router';
import { SettingsRow, SettingsSection } from '@/components/ui/SettingsSection';
import { SettingsScreen } from '@/components/ui/SettingsScreen';
import { SettingsSwitch } from '@/components/ui/SettingsSwitch';
import { SystemIcon } from '@/components/ui/SystemIcon';
import { Text } from '@/components/ui/Text';
import { useConfigStore } from '@/store/useConfigStore';
import { useConfigToggle } from '@/hooks/useConfigToggle';
import { activeStyleLabel } from '@/lib/keyboardStyleRules';
import { reconcileKeyboardToneFromAppGroup } from '@/lib/keyboardToneSync';
import { translationLabel } from '@/lib/keyboardTranslation';
import {
  keyboardCanTranslate,
  reconcileKeyboardTranslationFromAppGroup,
} from '@/lib/keyboardTranslationSync';
import { getDictationAgentName } from '@/lib/dictationAgent';
import {
  keyboardDirectDictationEnabled,
  keyboardDirectDictationSupported,
  keyboardDirectPauseAudioEnabled,
  keyboardDirectPauseAudioSupported,
} from '@/lib/keyboardDirectSetting';
import {
  clearKeyboardLearnedWords,
  keyboardHapticsEnabled,
  keyboardLeftHandedMode,
  keyboardLeftHandedModeSupported,
  keyboardSuggestionsEnabled,
  keyboardTypingLanguage,
  keyboardTypingLayout,
  offeredKeyboardTypingLanguages,
  offeredKeyboardTypingLayouts,
  reconcileKeyboardTypingFromAppGroup,
  setKeyboardHapticsEnabled,
  setKeyboardLeftHandedMode,
  setKeyboardSuggestionsEnabled,
  setKeyboardTypingLanguage,
  setKeyboardTypingLayout,
} from '@/lib/keyboardTypingSync';
import {
  BLUETOOTH_MIC_TIME_OPTIONS,
  MIC_TIME_OPTIONS,
  bluetoothMicTime,
  micTime,
  pausesOtherAudio,
  setBluetoothMicTime,
  setMicTime,
  setPausesOtherAudio,
} from '@/lib/warmMicSettings';
import { safeHaptics } from '@/lib/utils';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { LiveActivity } from '../../modules/live-activity/src';

const AUTOMATIC = 'automatic';

function alertNotSaved(): void {
  Alert.alert('Couldn’t save that setting', 'Your previous choice still applies. Try again.');
}

type MenuPickerProps<Value extends string> = {
  label: string;
  options: { value: Value; label: string }[];
  value: Value | null;
  onChange: (value: Value | null) => void;
  // Puts Automatic first: a null value, where the keyboard picks.
  hasAutomatic?: boolean;
};

// A row's value that opens a menu of choices.
function MenuPicker<Value extends string>({
  label,
  options,
  value,
  onChange,
  hasAutomatic = false,
}: MenuPickerProps<Value>): React.ReactElement {
  const current = options.find((option) => option.value === value);
  const currentLabel = current?.label ?? 'Automatic';
  return (
    <MenuView
      title={label}
      shouldOpenOnLongPress={false}
      actions={[
        ...(hasAutomatic
          ? [
              {
                id: AUTOMATIC,
                title: 'Automatic',
                state: current ? ('off' as const) : ('on' as const),
              },
            ]
          : []),
        ...options.map((option) => ({
          id: option.value,
          title: option.label,
          state: option.value === current?.value ? ('on' as const) : ('off' as const),
        })),
      ]}
      onPressAction={({ nativeEvent }) => {
        const next = options.find((option) => option.value === nativeEvent.event)?.value ?? null;
        if (next === (current?.value ?? null)) return;
        safeHaptics('selection');
        onChange(next);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${currentLabel}`}
        className="max-w-[200px] flex-row items-center gap-1.5"
      >
        <Text numberOfLines={1} className="shrink text-[15px] text-secondaryLabel">
          {currentLabel}
        </Text>
        <SystemIcon
          name="chevron.up.chevron.down"
          mdName="ChevronsUpDown"
          size={13}
          color="tertiaryLabel"
        />
      </Pressable>
    </MenuView>
  );
}

function confirmClearLearnedWords(): void {
  Alert.alert(
    'Clear learned words?',
    'The keyboard forgets the words it has learned from your typing.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear', style: 'destructive', onPress: clearKeyboardLearnedWords },
    ],
  );
}

const DIRECT_DICTATION_HELP_TITLE = 'When OpenWhispr still opens';

function explainDirectDictation(pauseSwitch: string | null): void {
  const supportsOpenAI = AppGroupStorage.supportsKeyboardDirectOpenAI;
  const openAI = supportsOpenAI
    ? '\n\nWith your own OpenAI key, you can dictate in the keyboard when cleanup also uses that key, uses Apple Intelligence or is off. Your custom cleanup prompt works too. The assistant, translation, custom styles and style language overrides use the app.'
    : '';
  const opensFor = supportsOpenAI
    ? 'other providers, Local Mode Whisper, a custom cleanup prompt in Local Mode'
    : 'Bring Your Own Key, Whisper, a custom cleanup prompt in Local Mode';
  const unlessPaused = pauseSwitch ? ` (unless ${pauseSwitch} is on)` : '';
  Alert.alert(
    DIRECT_DICTATION_HELP_TITLE,
    `When dictation and the voice assistant both use OpenWhispr Cloud, you can use both in the keyboard. In Local Mode, OpenWhispr Ribbon 1 and Parakeet type your words without cleanup and the assistant uses the app.${openAI}\n\nThe keyboard hands the take to OpenWhispr for ${opensFor}, or while other audio is playing${unlessPaused}. OpenWhispr records in place, with the keyboard staying in front, if its microphone is already open in the background; otherwise the app opens. You can’t record from the keyboard while OpenWhispr records a meeting.`,
  );
}

export default function KeyboardSettingsScreen() {
  const config = useConfigStore((state) => state.config);
  const styleSubtitle = activeStyleLabel(config);
  const translationTarget = config?.keyboardTranslationTarget ?? null;
  // The keyboard can change the style or language while OpenWhispr stays in front (dictating into
  // the app itself), which no foreground event reports, so take its choice whenever this screen shows.
  useFocusEffect(
    useCallback(() => {
      reconcileKeyboardToneFromAppGroup().catch(() => {});
      reconcileKeyboardTranslationFromAppGroup().catch(() => {});
      reconcileKeyboardTypingFromAppGroup().catch(() => {});
    }, []),
  );
  const agentName = config ? getDictationAgentName(config) : 'OpenWhispr';
  const supportsDirectDictation = keyboardDirectDictationSupported();
  const directDictation = keyboardDirectDictationEnabled(config);
  const handleToggleDirectDictation = useConfigToggle('keyboardDirectDictation');
  // Builds with warm-mic settings own the one dictation switch; an older build whose keyboard
  // only reads the shared snapshot field keeps its single switch, which also covers the assistant.
  const supportsPauseAudio = AppGroupStorage.supportsWarmMicSettings;
  const supportsLegacyPauseAudio = !supportsPauseAudio && keyboardDirectPauseAudioSupported();
  const handleTogglePauseAudio = useConfigToggle('keyboardDirectPauseAudio');
  const pauseSwitchName = supportsPauseAudio
    ? 'Pause audio when dictating'
    : supportsLegacyPauseAudio
      ? 'Pause audio to dictate'
      : null;
  const [dictationMode, setDictationMode] = useState(() => LiveActivity.isDictationModeEnabled());
  const [warmMic, setWarmMic] = useState(() => ({
    micTime: micTime(),
    bluetoothTime: bluetoothMicTime(),
    pausesOtherAudio: pausesOtherAudio(),
  }));

  return (
    <SettingsScreen>
      <SettingsSection title="Setup">
        {/* First because it is the prerequisite for everything below it, and
            because the person who needs it most is the one whose dictation just
            died. Routes to the recovery screen rather than Linking.openSettings():
            iOS only ever lands on Settings > OpenWhispr, and Full Access is two
            levels deeper, so the taps have to be taught. */}
        <SettingsRow
          iconStyle="line"
          icon="lock.shield"
          mdIcon="ShieldCheck"
          title="Full Access"
          description="Required for keyboard dictation. Tap for setup steps."
          onPress={() => router.push('/keyboard-full-access')}
        />
        {Platform.OS === 'ios' ? (
          <SettingsRow
            iconStyle="line"
            icon="command"
            mdIcon="Command"
            title="Hardware keyboard shortcut"
            description="Dictate into any app from a Magic Keyboard or other hardware keyboard"
            onPress={() => router.push('/(account)/hardware-keyboard')}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title="Dictation">
        {supportsDirectDictation ? (
          <SettingsRow
            iconStyle="line"
            icon="mic"
            mdIcon="Mic"
            title="Dictate in place"
            description="Beta. Records in the keyboard instead of switching to the app."
            descriptionAccessory={
              <Pressable
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={DIRECT_DICTATION_HELP_TITLE}
                onPress={() => explainDirectDictation(pauseSwitchName)}
                style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
              >
                <SystemIcon
                  name="questionmark.circle"
                  mdName="CircleHelp"
                  size={15}
                  color="secondaryLabel"
                />
              </Pressable>
            }
            rightElement={
              <SettingsSwitch
                accessibilityLabel="Dictate in place"
                value={directDictation}
                onValueChange={handleToggleDirectDictation}
              />
            }
            showChevron={false}
          />
        ) : null}
        {AppGroupStorage.supportsWarmMicSettings ? (
          <SettingsRow
            iconStyle="line"
            icon="pause.circle"
            mdIcon="CirclePause"
            title="Pause audio when dictating"
            description="Tries to pause music or a podcast during each dictation, then asks iOS to resume it (some apps stay paused). If iOS refuses when OpenWhispr records, it records over the audio; in the keyboard the pause is best effort. When off, audio keeps playing and dictation in the keyboard hands off to the app. Where the keyboard can run the voice assistant, it has its own switch in Voice Assistant settings."
            rightElement={
              <SettingsSwitch
                accessibilityLabel="Pause audio when dictating"
                value={warmMic.pausesOtherAudio}
                onValueChange={(next) => {
                  if (!setPausesOtherAudio(next)) return alertNotSaved();
                  setWarmMic((current) => ({ ...current, pausesOtherAudio: next }));
                }}
              />
            }
            showChevron={false}
          />
        ) : null}
        {supportsLegacyPauseAudio && directDictation ? (
          <SettingsRow
            iconStyle="line"
            icon="pause.circle"
            mdIcon="CirclePause"
            title="Pause audio to dictate"
            description="Beta. Tries to pause music or a podcast while you dictate or use the voice assistant in the keyboard, then asks iOS to resume it (best effort; some apps stay paused). When off, keyboard dictation can’t record in the keyboard while audio plays: OpenWhispr records instead, in place if its microphone is already open, otherwise by opening the app."
            rightElement={
              <SettingsSwitch
                accessibilityLabel="Pause audio to dictate"
                value={keyboardDirectPauseAudioEnabled(config)}
                onValueChange={handleTogglePauseAudio}
              />
            }
            showChevron={false}
          />
        ) : null}
        <SettingsRow
          iconStyle="line"
          icon="waveform"
          mdIcon="Activity"
          title="Dictation mode"
          description="Show OpenWhispr in the Dynamic Island while you dictate"
          rightElement={
            <SettingsSwitch
              value={dictationMode}
              onValueChange={(next) => {
                LiveActivity.setDictationMode(next);
                setDictationMode(next);
              }}
            />
          }
          showChevron={false}
        />
        <SettingsRow
          iconStyle="line"
          icon="keyboard"
          mdIcon="Keyboard"
          title="Tone & Style"
          subtitle={styleSubtitle}
          onPress={() => router.push('/(account)/keyboard-tone')}
        />
        {keyboardCanTranslate() ? (
          <SettingsRow
            iconStyle="line"
            icon="character.bubble"
            mdIcon="Languages"
            title="Translate dictation"
            subtitle={translationTarget ? translationLabel(translationTarget) : 'Off'}
            onPress={() => router.push('/(account)/keyboard-translation')}
          />
        ) : null}
        <SettingsRow
          iconStyle="line"
          icon="person.wave.2"
          mdIcon="UserRoundCog"
          title="Voice Assistant"
          description="Have the keyboard’s wand write for you"
          subtitle={agentName}
          onPress={() => router.push('/(account)/dictation-agent')}
        />
      </SettingsSection>
      {AppGroupStorage.supportsWarmMicSettings ? (
        <SettingsSection title="Microphone and audio">
          <SettingsRow
            iconStyle="line"
            icon="mic"
            mdIcon="Mic"
            title="Mic stays open"
            description="How long after a dictation"
            rightElement={
              <MenuPicker
                label="Mic stays open"
                options={MIC_TIME_OPTIONS}
                value={warmMic.micTime}
                onChange={(next) => {
                  if (!next) return;
                  if (!setMicTime(next)) return alertNotSaved();
                  setWarmMic((current) => ({ ...current, micTime: next }));
                }}
              />
            }
            showChevron={false}
          />
          <SettingsRow
            iconStyle="line"
            icon="headphones"
            mdIcon="Headphones"
            title="With Bluetooth audio"
            description="If audio was playing over Bluetooth when you started"
            rightElement={
              <MenuPicker
                label="With Bluetooth audio"
                options={BLUETOOTH_MIC_TIME_OPTIONS}
                value={warmMic.bluetoothTime}
                onChange={(next) => {
                  if (!next) return;
                  if (!setBluetoothMicTime(next)) return alertNotSaved();
                  setWarmMic((current) => ({ ...current, bluetoothTime: next }));
                }}
              />
            }
            showChevron={false}
          />
        </SettingsSection>
      ) : null}
      {Platform.OS === 'ios' ? (
        <SettingsSection title="Typing">
          <SettingsRow
            iconStyle="line"
            icon="character.bubble"
            mdIcon="Languages"
            title="Typing language"
            subtitle="Suggestions and autocorrect work in English, German, Spanish, French, Russian and Ukrainian; pinyin in Simplified Chinese"
            rightElement={
              <MenuPicker
                hasAutomatic
                label="Typing language"
                options={offeredKeyboardTypingLanguages(keyboardTypingLanguage(config))}
                value={keyboardTypingLanguage(config)}
                onChange={setKeyboardTypingLanguage}
              />
            }
            showChevron={false}
          />
          {keyboardTypingLanguage(config) !== 'zh' ? (
            <SettingsRow
              iconStyle="line"
              icon="keyboard"
              mdIcon="Keyboard"
              title="Layout"
              description={
                keyboardTypingLanguage(config) === 'ru'
                  ? 'Russian always types on ЙЦУКЕН; this layout is for the other languages'
                  : keyboardTypingLanguage(config) === 'uk'
                    ? 'Ukrainian always types on ЙЦУКЕН; this layout is for the other languages'
                    : undefined
              }
              rightElement={
                <MenuPicker
                  hasAutomatic
                  label="Layout"
                  options={offeredKeyboardTypingLayouts(
                    keyboardTypingLanguage(config),
                    keyboardTypingLayout(config),
                  )}
                  value={keyboardTypingLayout(config)}
                  onChange={setKeyboardTypingLayout}
                />
              }
              showChevron={false}
            />
          ) : null}
          <SettingsRow
            iconStyle="line"
            icon="hand.tap"
            mdIcon="Vibrate"
            title="Haptic feedback"
            description="A light tap on every key"
            rightElement={
              <SettingsSwitch
                accessibilityLabel="Haptic feedback"
                value={keyboardHapticsEnabled(config)}
                onValueChange={setKeyboardHapticsEnabled}
              />
            }
            showChevron={false}
          />
          <SettingsRow
            iconStyle="line"
            icon="text.cursor"
            mdIcon="TextCursorInput"
            title="Word suggestions"
            description="Show suggestions while you type; when off, the dictation button stays in place"
            rightElement={
              <SettingsSwitch
                accessibilityLabel="Word suggestions"
                value={keyboardSuggestionsEnabled(config)}
                onValueChange={setKeyboardSuggestionsEnabled}
              />
            }
            showChevron={false}
          />
          {keyboardLeftHandedModeSupported() ? (
            <SettingsRow
              iconStyle="line"
              icon="arrow.left.arrow.right"
              mdIcon="ArrowLeftRight"
              title="Left-handed mode"
              description="Move the dictation button to the left, with assistant and settings on the right"
              rightElement={
                <SettingsSwitch
                  accessibilityLabel="Left-handed mode"
                  value={keyboardLeftHandedMode(config)}
                  onValueChange={setKeyboardLeftHandedMode}
                />
              }
              showChevron={false}
            />
          ) : null}
          <SettingsRow
            iconStyle="line"
            icon="trash"
            mdIcon="Trash2"
            title="Clear learned words"
            destructive
            showChevron={false}
            onPress={confirmClearLearnedWords}
          />
        </SettingsSection>
      ) : null}
    </SettingsScreen>
  );
}
