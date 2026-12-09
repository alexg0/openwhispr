import { LANGUAGES } from '@/lib/languages';
import {
  GPT_TRANSCRIBE_PROMPT_CHARS,
  MAX_GPT_TRANSCRIBE_KEYWORDS,
  MAX_SHARED_KEYTERMS,
  SPEECH_PROMPT_MAX_CHARS,
  WHISPER_DECODER_PROMPT_CHARS,
  WHISPER_PROMPT_CHARS,
  cutToLength,
  decoderLength,
  dictionaryPromptLength,
  dictionaryPromptLimit,
  formatDictionaryPrompt,
  sharedDictionaryPromptChars,
} from '@/lib/transcriptionPromptCap';
import { whisperTakesLanguage } from '@/lib/whisperLanguages';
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

// The written prompt, then the languages, within the model's budget: a provider rejects a request
// over its cap, and a Whisper decoder drops the head of what it can't read. The written prompt
// comes first; the languages are listed by code when names don't fit, preferred first, and as
// many as still fit.
function promptHead(
  speechPrompt: string,
  languages: string[],
  limit: number,
  measure: (text: string) => number = (text) => text.length,
): string {
  const written = cutToLength(speechPrompt, limit, measure).trimEnd();
  if (!languages.length) return written;
  const named = joinLines([written, languageLine(languages)]);
  if (measure(named) <= limit) return named;
  for (let count = languages.length; count > 0; count -= 1) {
    const codes = languages.slice(0, count).join(', ');
    const listed = joinLines([written, `Languages spoken, preferred first: ${codes}.`]);
    if (measure(listed) <= limit) return listed;
  }
  return written;
}

const joinLines = (lines: string[]): string => lines.filter(Boolean).join('\n');

// OpenAI rejects the whole request for a keyword holding any of these.
const REFUSED_IN_KEYWORD = /[<>\r\n]/;

// Personal words first, then shared ones. Those past the keyword count or character budget
// come back as overflow, to ride in the prompt.
function keywordTiers(tiers: string[][]): { keywords: string[]; overflow: string[][] } {
  const keywords: string[] = [];
  const overflow: string[][] = tiers.map(() => []);
  let length = 0;
  let shared = 0;
  let full = false;
  tiers.forEach((tier, index) => {
    for (const word of tier) {
      if (REFUSED_IN_KEYWORD.test(word) || !word.trim()) continue;
      if (index > 0) {
        if (shared >= MAX_SHARED_KEYTERMS) return;
        shared += 1;
      }
      full =
        full ||
        keywords.length >= MAX_GPT_TRANSCRIBE_KEYWORDS ||
        length + word.length > GPT_TRANSCRIBE_PROMPT_CHARS;
      if (full) {
        overflow[index].push(word);
      } else {
        length += word.length;
        keywords.push(word);
      }
    }
  });
  return { keywords, overflow };
}

// What a request that is not dictation (a file upload) is told: the dictionary prompt and the
// one language its caller named. The written prompt and the picked set steer dictation only.
export function uploadHints(input: {
  route: { providerId: string; endpoint: string; modelId: string };
  language?: string;
  tiers: string[][];
}): SpeechHints {
  const limit = dictionaryPromptLimit(input.route);
  const prompt = formatDictionaryPrompt(input.tiers, limit, {
    sharedChars: sharedDictionaryPromptChars(limit),
    sharedWords: MAX_SHARED_KEYTERMS,
    measure: dictionaryPromptLength(input.route),
  });
  return {
    ...(input.language ? { language: input.language } : {}),
    ...(prompt ? { prompt } : {}),
  };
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

  // A code the decoder doesn't know fails the request or misleads it; the prompt still names it.
  // What a Custom server's engine takes is unknown, so it gets the picked code as it is.
  const hinted = route.providerId === 'custom' ? languages : languages.filter(whisperTakesLanguage);

  // gpt-transcribe takes each hint in its own field, and `languages` replaces `language`.
  if (route.providerId === 'openai' && route.modelId.startsWith('gpt-transcribe')) {
    const limit = GPT_TRANSCRIBE_PROMPT_CHARS;
    const head = promptHead(speechPrompt, languages, limit);
    const { keywords, overflow } = keywordTiers(tiers);
    const rest = formatDictionaryPrompt(overflow, Math.max(0, limit - head.length - 1));
    const prompt = joinLines([head, rest]);
    return {
      ...(prompt ? { prompt } : {}),
      ...(hinted.length ? { languages: hinted } : {}),
      ...(keywords.length ? { keywords } : {}),
    };
  }

  const limit = dictionaryPromptLimit(route);
  const routeMeasure = dictionaryPromptLength(route);
  // Everyone else takes one language code at most, so several are named in the prompt. The
  // written prompt comes first and the dictionary gets what is left of the model's budget.
  // A Whisper decoder drops the head of what it can't read, so beside a written prompt or a list of
  // languages the whole text, personal words included, is held to an estimate of what it reads.
  const windowed = (!!speechPrompt || languages.length > 1) && limit <= WHISPER_PROMPT_CHARS;
  const budget = windowed ? WHISPER_DECODER_PROMPT_CHARS : limit;
  const measure = windowed
    ? (text: string) => Math.max(decoderLength(text), routeMeasure(text))
    : routeMeasure;
  const single = languages.length === 1 ? hinted[0] : undefined;
  const head = promptHead(speechPrompt, single ? [] : languages, budget, measure);
  const used = head ? measure(head) + 1 : 0;
  const dictionary = formatDictionaryPrompt(tiers, Math.max(0, budget - used), {
    sharedChars: Math.max(0, sharedDictionaryPromptChars(budget) - used),
    sharedWords: MAX_SHARED_KEYTERMS,
    measure,
  });
  const prompt = joinLines([head, dictionary]);
  return {
    ...(single ? { language: single } : {}),
    ...(prompt ? { prompt } : {}),
  };
}
