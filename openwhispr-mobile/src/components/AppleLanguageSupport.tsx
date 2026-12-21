import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { Text } from '@/components/ui/Text';
import { AppleLLM } from '../../modules/apple-llm/src';
import { runAppleLanguageTest, type LanguageTestResult } from '@/lib/appleLanguageTest';

const OUTCOME_TEXT: Record<LanguageTestResult['outcome'], string> = {
  cleaned: 'Cleaned',
  unchanged: 'Unchanged',
  other_language: 'Replied in another language',
  refused: 'Refused',
  script_missing: 'Dropped some of the text',
  unverified_reply: "The reply couldn't be checked against the language",
  unsupported_language: "Not cleaned: Apple Intelligence doesn't support this language",
  unverified_language: 'Not cleaned: the language could not be confirmed',
  no_sample: 'No sample text for this language',
};

/** What Apple Intelligence says about one picked language, with a Test that runs one cleanup. */
export function AppleLanguageSupport({ code }: { code: string }): React.JSX.Element | null {
  const [supported, setSupported] = useState<boolean | undefined>(undefined);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<LanguageTestResult>();

  useEffect(() => {
    let live = true;
    AppleLLM.supportsLocale(code).then((answer) => {
      if (live) setSupported(answer);
    });
    return () => {
      live = false;
    };
  }, [code]);

  if (!AppleLLM.isAvailable()) return null;
  const label =
    supported === undefined
      ? 'Apple Intelligence: unknown'
      : supported
        ? 'Apple Intelligence: supported'
        : 'Apple Intelligence: not supported';

  return (
    <View className="flex-row items-center gap-2">
      <Text className="flex-1 text-[13px] text-secondaryLabel">
        {result ? `${label} · ${OUTCOME_TEXT[result.outcome]}` : label}
      </Text>
      {testing ? (
        <ActivityIndicator size="small" />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Test Apple Intelligence cleanup for ${code}`}
          hitSlop={8}
          onPress={async () => {
            setTesting(true);
            setResult(await runAppleLanguageTest(code));
            setTesting(false);
          }}
        >
          <Text className="text-[13px] text-brand">Test</Text>
        </Pressable>
      )}
    </View>
  );
}
