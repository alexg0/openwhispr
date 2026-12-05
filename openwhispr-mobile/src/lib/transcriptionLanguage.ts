import { useConfigStore } from '@/store/useConfigStore';
import type { UserConfig } from '@/types';

/**
 * The picked language codes as saved (regional variants kept), preferred first. Empty = auto-detect.
 *
 * The language screen writes the whole set to `languages` with `languagesPicked`. Before it has,
 * onboarding's multi-select wrote `languages` and the single Settings pick `preferredLanguage`;
 * that single pick wins, and an 'auto' there means auto-detect, not the onboarding list.
 */
export function getPickedTranscriptionLanguages(config: UserConfig | null): string[] {
  const preferred = config?.preferredLanguage;
  const languages = config?.languages ?? [];
  if (!config?.languagesPicked && preferred) return preferred === 'auto' ? [] : [preferred];
  if (preferred && languages.includes(preferred)) {
    return [preferred, ...languages.filter((code) => code !== preferred)];
  }
  return languages;
}

/** The picked set as base ISO-639-1 codes, deduped, preferred first. */
export function getPreferredTranscriptionLanguages(): string[] {
  const picked = getPickedTranscriptionLanguages(useConfigStore.getState().config);
  return [...new Set(picked.map((code) => code.split('-')[0]))];
}

/**
 * Picks the single-language hint for engines that accept one code (Whisper, the cloud API).
 * Returns the code only when exactly one language is selected, or undefined (auto-detect)
 * for zero or multiple selections.
 */
export function getPreferredTranscriptionLanguage(): string | undefined {
  const languages = getPreferredTranscriptionLanguages();
  return languages.length === 1 ? languages[0] : undefined;
}
