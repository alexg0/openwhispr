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
  return config?.dictationLanguages ?? settingLanguages(config);
}

// The one Settings pick, else the onboarding list.
function settingLanguages(config: UserConfig | null): string[] {
  const preferred = config?.preferredLanguage;
  if (preferred) return preferred === 'auto' ? [] : [preferred];
  return config?.languages ?? [];
}

const baseCodes = (codes: string[]): string[] => [
  ...new Set(codes.map((code) => code.split('-')[0])),
];

/** The picked set as base ISO-639-1 codes, deduped, preferred first. */
export function getPreferredTranscriptionLanguages(): string[] {
  return baseCodes(getPickedTranscriptionLanguages(useConfigStore.getState().config));
}

/**
 * What uploads and meetings go by: the picked set steers dictation only, so a second dictation
 * language must not take away their language hint (the preferred one).
 */
export function getUploadAndMeetingLanguages(): string[] {
  return baseCodes(settingLanguages(useConfigStore.getState().config));
}

/** The single-language hint for an upload or a meeting; undefined = auto-detect. */
export function getUploadAndMeetingLanguage(): string | undefined {
  const languages = getUploadAndMeetingLanguages();
  return languages.length === 1 ? languages[0] : undefined;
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
