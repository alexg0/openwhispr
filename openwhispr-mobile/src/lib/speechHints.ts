import { LANGUAGES } from '@/lib/languages';
import {
  GPT_TRANSCRIBE_PROMPT_CHARS,
  MAX_SHARED_KEYTERMS,
  SPEECH_PROMPT_MAX_CHARS,
  dictionaryPromptLimit,
  formatDictionaryPrompt,
  sharedDictionaryPromptChars,
} from '@/lib/transcriptionPromptCap';
import { useConfigStore } from '@/store/useConfigStore';

export interface SpeechHints {
  language?: string;
  prompt?: string;
  languages?: string[];
  keywords?: string[];
}

export function getSpeechPrompt(): string {
  const prompt = useConfigStore.getState().config?.speechPrompt ?? '';
  return prompt.trim().slice(0, SPEECH_PROMPT_MAX_CHARS).trim();
}

export function languageName(code: string): string {
  const match =
    LANGUAGES.find((language) => language.code === code) ??
    LANGUAGES.find((language) => language.code.startsWith(`${code}-`));
  return match ? match.label.replace(/ \(.*\)$/, '') : code;
}

function languageLine(languages: string[]): string {
  const [preferred, ...others] = languages.map(languageName);
  return others.length
    ? `Languages spoken: ${preferred} (preferred), ${others.join(', ')}.`
    : `Language spoken: ${preferred}.`;
}

const joinLines = (lines: string[]): string => lines.filter(Boolean).join('\n');

// OpenAI rejects the whole request for a keyword holding any of these.
const REFUSED_IN_KEYWORD = /[<>\r\n]/;

// Personal words first, then shared ones, within the budget.
function keywords(tiers: string[][]): string[] {
  const kept: string[] = [];
  let length = 0;
  let shared = 0;
  tiers.forEach((tier, index) => {
    for (const word of tier) {
      if (REFUSED_IN_KEYWORD.test(word) || !word.trim()) continue;
      if (index > 0 && shared >= MAX_SHARED_KEYTERMS) return;
      if (length + word.length > GPT_TRANSCRIBE_PROMPT_CHARS) return;
      length += word.length;
      if (index > 0) shared += 1;
      kept.push(word);
    }
  });
  return kept;
}

/**
 * What one Bring Your Own Key transcription is told, in the shape its API takes.
 * `languages` is preferred first; empty means auto-detect.
 */
export function providerSpeechHints(input: {
  route: { providerId: string; endpoint: string; modelId: string };
  languages: string[];
  speechPrompt: string;
  tiers: string[][];
}): SpeechHints {
  const { route, languages, speechPrompt, tiers } = input;

  // gpt-transcribe takes each hint in its own field, and `languages` replaces `language`.
  if (route.providerId === 'openai' && route.modelId.startsWith('gpt-transcribe')) {
    const prompt = joinLines([speechPrompt, languages.length ? languageLine(languages) : '']);
    const words = keywords(tiers);
    return {
      ...(prompt ? { prompt } : {}),
      ...(languages.length ? { languages } : {}),
      ...(words.length ? { keywords: words } : {}),
    };
  }

  // Everyone else takes one language code at most, so several are named in the prompt. The
  // written prompt comes first and the dictionary gets what is left of the model's budget.
  const head = joinLines([speechPrompt, languages.length > 1 ? languageLine(languages) : '']);
  const limit = dictionaryPromptLimit(route);
  const used = head ? head.length + 1 : 0;
  const dictionary = formatDictionaryPrompt(tiers, Math.max(0, limit - used), {
    sharedChars: Math.max(0, sharedDictionaryPromptChars(limit) - used),
    sharedWords: MAX_SHARED_KEYTERMS,
  });
  const prompt = joinLines([head, dictionary]);
  return {
    ...(languages.length === 1 ? { language: languages[0] } : {}),
    ...(prompt ? { prompt } : {}),
  };
}
