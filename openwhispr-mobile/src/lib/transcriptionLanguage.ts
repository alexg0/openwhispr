import { useConfigStore } from '@/store/useConfigStore';
import type { UserConfig } from '@/types';

/**
 * The picked language codes as saved (regional variants kept), preferred first. Empty = auto-detect.
 *
 * The language screen writes `dictationLanguages`; `languages` stays the onboarding answer, which
 * the assistant reads. Before that screen has saved, the single Settings pick `preferredLanguage`
 * wins, and an 'auto' there means auto-detect, not the onboarding list.
 */
export function getPickedTranscriptionLanguages(config: UserConfig | null): string[] {
  if (config?.dictationLanguages) return config.dictationLanguages;
  const preferred = config?.preferredLanguage;
  if (preferred) return preferred === 'auto' ? [] : [preferred];
  return config?.languages ?? [];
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
