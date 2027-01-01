import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View, FlatList, TextInput, Pressable, type ListRenderItem } from 'react-native';
import { Text } from '@/components/ui/Text';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { SystemIcon } from '@/components/ui/SystemIcon';
import { readableColumn } from '@/components/ui/readableColumn';
import { useConfigStore } from '@/store/useConfigStore';
import { useThemePalette } from '@/hooks/useThemePalette';
import { AppFont } from '@/lib/fonts';
import { safeHaptics } from '@/lib/utils';
import { LANGUAGES, type Language } from '@/lib/languages';
import { LOCAL_MODEL_TITLES, languageByCode, localModelLanguages } from '@/lib/localModelCatalog';
import type { LocalModelKey } from '@/lib/localModelCatalog';
import { getPickedTranscriptionLanguages } from '@/lib/transcriptionLanguage';
import { whisperTakesLanguage } from '@/lib/whisperLanguages';
import { AppleLanguageSupport } from '@/components/AppleLanguageSupport';

const ROW_HEIGHT = 52;

const MODEL_BASE_CODES = (Object.keys(LOCAL_MODEL_TITLES) as LocalModelKey[]).map((model) => ({
  title: LOCAL_MODEL_TITLES[model],
  codes: new Set(localModelLanguages(model).map(({ code }) => code.split('-')[0])),
}));

function describeLanguage(code: string): Language {
  return LANGUAGES.find((language) => language.code === code) ?? languageByCode(code);
}

function onDeviceModels(code: string): string {
  const base = code.split('-')[0];
  const titles = MODEL_BASE_CODES.filter(({ codes }) => codes.has(base)).map(({ title }) => title);
  return titles.length ? `On this device: ${titles.join(', ')}` : 'No on-device model';
}

// Only whisper-1 points to a published language list (Whisper's). gpt-transcribe, the 4o
// transcribe models, Groq and Custom servers publish none.
function hostedModels(code: string): string {
  return whisperTakesLanguage(code) ? 'Hosted: whisper-1, others unknown' : 'Hosted: unknown';
}

function RowSeparator() {
  return <View className="ml-14 h-px bg-separator" />;
}

type LanguageRowProps = {
  language: Language;
  isSelected: boolean;
  onPress: (code: string) => void;
};

type PickedLanguagesProps = {
  picked: string[];
  onPrefer: (code: string) => void;
  onRemove: (code: string) => void;
};

function PickedLanguages({ picked, onPrefer, onRemove }: PickedLanguagesProps) {
  return (
    <View className="border-b border-separator pb-3 pt-4">
      <Text className="px-4 pb-1 text-[13px] uppercase text-secondaryLabel">Your Languages</Text>
      {picked.map((code, index) => {
        const language = describeLanguage(code);
        return (
          <View key={code} className="flex-row items-center gap-3 px-4 py-2">
            <Text className="text-[22px]">{language.flag}</Text>
            <View className="min-w-0 flex-1">
              <Text className="text-[17px] text-label">{language.label}</Text>
              <Text className="text-[13px] text-secondaryLabel">{onDeviceModels(code)}</Text>
              <Text className="text-[13px] text-secondaryLabel">{hostedModels(code)}</Text>
              <AppleLanguageSupport code={code} />
            </View>
            {index === 0 ? (
              <Text className="text-[13px] font-semibold text-secondaryLabel">Preferred</Text>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Prefer ${language.label}`}
                onPress={() => onPrefer(code)}
                hitSlop={8}
              >
                <Text className="text-[15px] text-brand">Prefer</Text>
              </Pressable>
            )}
            {/* A saved code the list below lacks (a bare 'en') can only be removed here. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${language.label}`}
              onPress={() => onRemove(code)}
              hitSlop={8}
            >
              <SystemIcon
                name="xmark.circle.fill"
                mdName="XCircle"
                size={18}
                color="tertiaryLabel"
              />
            </Pressable>
          </View>
        );
      })}
      <Text className="px-4 pt-1 text-[13px] text-secondaryLabel">
        Hosted support is named only where a published language list covers it.
      </Text>
    </View>
  );
}

function LanguageRow({ language, isSelected, onPress }: LanguageRowProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      onPress={() => onPress(language.code)}
      className={isSelected ? 'bg-brand/10 active:bg-brand/20' : 'active:bg-tertiarySystemFill'}
      style={{ height: ROW_HEIGHT }}
    >
      <View className="flex-row items-center gap-3 px-4 py-3">
        <Text className="text-[22px]">{language.flag}</Text>
        <Text className="flex-1 text-[17px] text-label" numberOfLines={1}>
          {language.label}
        </Text>
        {isSelected ? (
          <SystemIcon name="checkmark" mdName="Check" size={18} color="systemBlue" />
        ) : null}
      </View>
    </Pressable>
  );
}

export default function TranscriptionLanguageScreen() {
  const { palette } = useThemePalette();
  const updateConfig = useConfigStore((s) => s.updateConfig);
  // Held here, not re-read per tap: the store updates after an await, so quick taps would drop picks.
  const [picked, setPicked] = useState(() =>
    getPickedTranscriptionLanguages(useConfigStore.getState().config),
  );
  const [query, setQuery] = useState('');
  const headerHeight = useHeaderHeight();

  const filtered = useMemo<Language[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return LANGUAGES;
    return LANGUAGES.filter(
      (l) => l.label.toLowerCase().includes(q) || l.code.toLowerCase().includes(q),
    );
  }, [query]);

  const [failed, setFailed] = useState(false);
  const latestSave = useRef(0);
  const save = useCallback(
    async (next: string[]) => {
      safeHaptics('light');
      setPicked(next);
      setFailed(false);
      const attempt = ++latestSave.current;
      await updateConfig({ dictationLanguages: next, preferredLanguage: next[0] ?? 'auto' });
      // Each save carries the whole set, so only the newest one's result matters.
      if (attempt === latestSave.current) setFailed(!!useConfigStore.getState().error);
    },
    [updateConfig],
  );

  const toggle = useCallback(
    (code: string) => {
      if (code === 'auto') return save([]);
      save(picked.includes(code) ? picked.filter((other) => other !== code) : [...picked, code]);
    },
    [picked, save],
  );

  const remove = useCallback(
    (code: string) => save(picked.filter((other) => other !== code)),
    [picked, save],
  );

  const prefer = useCallback(
    (code: string) => save([code, ...picked.filter((other) => other !== code)]),
    [picked, save],
  );

  const renderItem = useCallback<ListRenderItem<Language>>(
    ({ item }) => (
      <LanguageRow
        language={item}
        isSelected={item.code === 'auto' ? picked.length === 0 : picked.includes(item.code)}
        onPress={toggle}
      />
    ),
    [picked, toggle],
  );

  return (
    <View className="flex-1 bg-systemBackground" style={{ paddingTop: headerHeight }}>
      <View className="border-b border-separator px-4 py-2">
        <View
          style={[readableColumn, { borderCurve: 'continuous' }]}
          className="flex-row items-center gap-2 rounded-[10px] bg-secondarySystemBackground px-3 py-2"
        >
          <SystemIcon name="magnifyingglass" mdName="Search" size={15} color="secondaryLabel" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search languages"
            placeholderTextColor={palette.textTertiary}
            autoCorrect={false}
            autoCapitalize="none"
            className="flex-1 text-[16px] text-label"
            returnKeyType="search"
            style={{ fontFamily: AppFont.regular }}
          />
          {query.length > 0 ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <SystemIcon
                name="xmark.circle.fill"
                mdName="XCircle"
                size={16}
                color="tertiaryLabel"
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      {failed ? (
        <View className="flex-row items-center justify-between gap-3 border-b border-separator px-4 py-2">
          <Text accessibilityRole="alert" className="min-w-0 flex-1 text-[13px] text-systemRed">
            Not saved. Your languages are unchanged on this phone.
          </Text>
          <Pressable accessibilityRole="button" onPress={() => save(picked)} hitSlop={8}>
            <Text className="text-[15px] text-brand">Retry</Text>
          </Pressable>
        </View>
      ) : null}

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.code}
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={[readableColumn, { paddingBottom: 40 }]}
        ListHeaderComponent={
          !query && picked.length > 0 ? (
            <PickedLanguages picked={picked} onPrefer={prefer} onRemove={remove} />
          ) : undefined
        }
        ItemSeparatorComponent={RowSeparator}
        renderItem={renderItem}
        ListEmptyComponent={
          <View className="items-center px-6 py-12">
            <Text className="text-[15px] text-tertiaryLabel">
              No languages match &quot;{query}&quot;
            </Text>
          </View>
        }
      />
    </View>
  );
}
