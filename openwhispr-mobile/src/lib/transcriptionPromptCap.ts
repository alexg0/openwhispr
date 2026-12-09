// Per-provider budgets for the custom-dictionary transcription prompt.
// Groq rejects prompts > 896 chars (also via a custom endpoint); 890 leaves margin.
export const GROQ_PROMPT_CHARS = 890;
// Whisper-family decoders read at most 223 prompt tokens and keep the tail of
// anything longer; 900 chars bounds the request without deciding which words survive.
export const WHISPER_PROMPT_CHARS = 900;
// What that 223-token window is worth in characters for a comma-separated list
// of names and terms (~2.3-2.9 chars/token). Same value as desktop's
// WHISPER_DECODER_PROMPT_CHARS. An estimate: only the model's tokenizer knows the real count.
export const WHISPER_DECODER_PROMPT_CHARS = 550;
// A text's length in the characters that budget is counted in. Past Latin, Greek and Cyrillic a
// character can cost a whole token or more (Chinese, Hindi), so it counts for 3. So do digits, and
// commas: short entries, such as language codes, cost about two tokens for every four characters.
export function decoderLength(text: string): number {
  const dense = text.match(/[^\u0000-\u002B\u002D-\u002F\u003A-\u052F\u1E00-\u206F]/g)?.length ?? 0;
  return text.length + dense * 2;
}
// The longest opening of `text` costing at most `max`. Priced character by character: a dense
// opening costs more than the text's average. `for of` keeps a surrogate pair whole.
export function cutToLength(text: string, max: number, measure: (part: string) => number): string {
  let head = '';
  let cost = 0;
  for (const character of text) {
    cost += measure(character);
    if (cost > max) break;
    head += character;
  }
  return head;
}
// gpt-4o-transcribe models are LLMs with a 16k context; this guards against an
// absurd list crowding out a long dictation, not a limit anyone should hit.
export const TRANSCRIBE_PROMPT_CHARS = 8000;

// OpenAI states no number for gpt-transcribe's prompt, only that an over-long one rejects the
// request. It reads far past Whisper's 224 tokens, so it gets the 4o transcribe budget; the same
// budget bounds its keywords' total length, which OpenAI doesn't limit either.
export const GPT_TRANSCRIBE_PROMPT_CHARS = 8000;
// OpenAI rejects a multipart form of more than about 1,000 parts; the same ceiling as desktop's
// MAX_TRANSCRIPTION_KEYWORDS.
export const MAX_GPT_TRANSCRIBE_KEYWORDS = 900;
// The written speech prompt as typed and saved. A Whisper request can carry less of it:
// its window is smaller for dense scripts.
export const SPEECH_PROMPT_MAX_CHARS = 500;

export function dictionaryPromptLimit(input: {
  providerId: string;
  endpoint: string;
  modelId: string;
}): number {
  if (input.providerId === 'groq' || new URL(input.endpoint).hostname === 'api.groq.com') {
    return GROQ_PROMPT_CHARS;
  }
  const model = input.modelId.toLowerCase();
  if (model.startsWith('gpt-4o')) return TRANSCRIBE_PROMPT_CHARS;
  return WHISPER_PROMPT_CHARS;
}

// Shared words fill a Whisper-style prompt only up to what the decoder reads:
// past it they are never decoded, so a near-silent dictation could echo them
// back. Budgets past the Whisper ones (the 4o transcribe models) are read
// whole, so they keep their own limit. Mirrors desktop's sharedDictionaryPromptChars.
export function sharedDictionaryPromptChars(limit: number): number {
  return limit <= WHISPER_PROMPT_CHARS ? Math.min(limit, WHISPER_DECODER_PROMPT_CHARS) : limit;
}

// At most this many shared words ride in a transcription prompt, as in
// desktop's keyterms, keywords and prompts (MAX_SHARED_KEYTERMS).
export const MAX_SHARED_KEYTERMS = 100;
// OpenWhispr Cloud's Gemini route keeps the first 100 terms of the prompt
// (openwhispr-api lib/providers/gemini.ts), and the prompt opens with shared
// words, so shared words must stop before the total reaches it. Same as
// desktop's PROMPT_HEAD_TERMS.
export const PROMPT_HEAD_TERMS = 100;

// The terms a provider splits a prompt entry into: a personal entry may hold commas.
const termCount = (word: string): number =>
  word.split(/[,\r\n]+/).filter((term) => term.trim()).length || 1;

export interface SharedPromptLimits {
  sharedChars?: number;
  sharedWords?: number;
  totalTerms?: number;
  // What a word costs against the character limits: its length unless the caller says otherwise.
  measure?: (text: string) => number;
}

// Builds the dictionary prompt from priority tiers (personal, space, workspace).
// Whole words are kept greedily, highest tier first, so a long shared list can
// only ever crowd out lower-priority words. They are emitted lowest tier first:
// Whisper-family decoders keep the TAIL of an over-long prompt, so the user's
// own words belong there. `maxChars` bounds the whole prompt; the shared limits
// (`sharedChars` for the prompt's length once shared words join it,
// `sharedWords`, `totalTerms`) bound only the shared fill, so personal words
// keep the full limit. A personal-only list that fits is the plain ", "-joined
// string it always was. Ported from desktop dictionaryPromptCap.js.
export function formatDictionaryPrompt(
  tiers: string[][],
  maxChars: number,
  {
    sharedChars = Infinity,
    sharedWords = Infinity,
    totalTerms = Infinity,
    measure = (text: string) => text.length,
  }: SharedPromptLimits = {},
): string {
  const kept: string[][] = tiers.map(() => []);
  let length = 0;
  let count = 0;
  let terms = 0;
  let shared = 0;
  let full = false;
  for (let tier = 0; tier < tiers.length && !full; tier++) {
    for (const word of tiers[tier]) {
      const next = length + measure(word) + (count > 0 ? measure(', ') : 0);
      const nextTerms = terms + termCount(word);
      // Strict priority: the first word that doesn't fit ends the fill.
      full =
        next > maxChars ||
        (tier > 0 && (next > sharedChars || shared >= sharedWords || nextTerms > totalTerms));
      if (full) break;
      length = next;
      terms = nextTerms;
      count++;
      if (tier > 0) shared++;
      kept[tier].push(word);
    }
  }
  const first = tiers[0]?.[0];
  if (count === 0 && first !== undefined && measure(first) > maxChars) {
    // A first personal entry longer than the whole budget is sent cut off (at
    // its last comma, in UTF-16 units), as the trim this replaced did, rather
    // than dropping the prompt; nothing joins it. Shared words are never cut.
    // Same rule as desktop's selectDictionaryPromptTiers.
    const head = cutToLength(first, maxChars, measure);
    const lastComma = head.lastIndexOf(',');
    const cut = lastComma > 0 ? head.slice(0, lastComma) : head;
    if (cut) kept[0].push(cut);
  }
  return kept.reverse().flat().join(', ');
}

// For prompts the app never trimmed before shared words existed: shared words
// fill up to `maxChars`, but the personal tier (tiers[0]) is always sent whole.
export function promptLimitKeepingPersonal(tiers: string[][], maxChars: number): number {
  return Math.max(maxChars, (tiers[0] ?? []).join(', ').length);
}

// The speech-to-text hint OpenWhispr Cloud gets for these tiers (TranscriptionService, and the
// snapshot the keyboard sends itself). Its Groq provider keeps only the head 896 characters, its
// Whisper decoder reads only the decoder window, and its Gemini route keeps the first
// PROMPT_HEAD_TERMS terms, so shared words fill at most that; personal words are never cut.
export function cloudDictationPrompt(tiers: string[][]): string {
  return formatDictionaryPrompt(tiers, promptLimitKeepingPersonal(tiers, GROQ_PROMPT_CHARS), {
    sharedChars: sharedDictionaryPromptChars(GROQ_PROMPT_CHARS),
    sharedWords: MAX_SHARED_KEYTERMS,
    totalTerms: PROMPT_HEAD_TERMS,
  });
}
