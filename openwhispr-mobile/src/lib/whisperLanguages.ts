import registry from '@/config/languageRegistry.json';

const NOT_IN_WHISPER = new Set(
  (registry.languages as { code: string; whisper?: boolean }[])
    .filter(({ code, whisper }) => code !== 'auto' && whisper === false)
    .map(({ code }) => code),
);

/**
 * Whether a language code may be sent to a Whisper or hosted decoder as a hint. A code the
 * registry doesn't list is let through, as desktop's getWhisperLanguageHint does.
 */
export function whisperTakesLanguage(code: string): boolean {
  return !NOT_IN_WHISPER.has(code.split('-')[0].toLowerCase());
}
