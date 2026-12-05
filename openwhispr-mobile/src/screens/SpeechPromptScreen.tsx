import React, { useCallback, useState } from 'react';
import { Keyboard, Pressable, TextInput, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { SettingsScreen } from '@/components/ui/SettingsScreen';
import { SettingsSection } from '@/components/ui/SettingsSection';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { AppFont } from '@/lib/fonts';
import { SPEECH_PROMPT_MAX_CHARS } from '@/lib/transcriptionPromptCap';
import { safeHaptics } from '@/lib/utils';
import { useConfigStore } from '@/store/useConfigStore';

export default function SpeechPromptScreen(): React.JSX.Element {
  const saved = useConfigStore((state) => state.config?.speechPrompt ?? '');
  const updateConfig = useConfigStore((state) => state.updateConfig);
  const keyboardHeight = useKeyboardHeight();
  const [draft, setDraft] = useState(saved);
  const [failed, setFailed] = useState(false);
  const isDirty = draft.trim() !== saved;

  const save = useCallback(async (): Promise<void> => {
    Keyboard.dismiss();
    setFailed(false);
    await updateConfig({ speechPrompt: draft.trim() });
    // updateConfig reports a failed write on the store; the draft then stays unsaved.
    if (useConfigStore.getState().error) return setFailed(true);
    safeHaptics('success');
  }, [draft, updateConfig]);

  return (
    <View className="flex-1 bg-systemBackground">
      <SettingsScreen
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ paddingBottom: keyboardHeight + 40 }}
      >
        <View className="mx-4 mb-2 px-4">
          <Text className="text-[13px] text-secondaryLabel">
            Tell the speech model what you talk about: topics, style, or how to write things. Your
            dictionary words are added after it.
          </Text>
        </View>

        <SettingsSection>
          <View className="px-4 py-3">
            <TextInput
              accessibilityLabel="Speech prompt"
              value={draft}
              onChangeText={setDraft}
              maxLength={SPEECH_PROMPT_MAX_CHARS}
              multiline
              textAlignVertical="top"
              scrollEnabled={false}
              placeholder="For example: Notes about software projects."
              placeholderTextColor="#9CA3AF"
              className="min-h-[120px] text-[15px] leading-[22px] text-label"
              style={{ fontFamily: AppFont.regular }}
            />
          </View>
        </SettingsSection>

        <View className="mx-4 -mt-5 mb-6 gap-1 px-4">
          <Text className="text-[13px] text-secondaryLabel">
            {`${draft.length} of ${SPEECH_PROMPT_MAX_CHARS} characters. Used with Bring Your Own Key and Whisper on this device. OpenWhispr Cloud and Parakeet don't use it. Whisper, Groq and Custom models read only a short prompt: a long one is cut at the end, and some language and dictionary hints may be left out.`}
          </Text>
        </View>

        {failed ? (
          <View className="mx-4 mb-2 px-4">
            <Text accessibilityRole="alert" className="text-[13px] text-systemRed">
              Couldn&apos;t save your prompt. Please try again.
            </Text>
          </View>
        ) : null}

        <View className="mx-4">
          <Pressable
            accessibilityRole="button"
            onPress={save}
            disabled={!isDirty}
            className={'items-center rounded-[10px] py-3 ' + (isDirty ? 'bg-brand' : 'bg-brand/30')}
            style={({ pressed }) => ({ borderCurve: 'continuous', opacity: pressed ? 0.85 : 1 })}
          >
            <Text className="text-[15px] font-semibold text-white">Save Prompt</Text>
          </Pressable>
        </View>
      </SettingsScreen>
    </View>
  );
}
