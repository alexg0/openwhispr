import { AppleLLM } from './appleLLM';

// Scripts a spoken take can be written in. A reply that drops one of a take's scripts has
// translated or transliterated part of it, whatever language the model says it wrote.
const SCRIPT_NAMES = [
  'Latin',
  'Cyrillic',
  'Greek',
  'Arabic',
  'Hebrew',
  'Han',
  'Hiragana',
  'Katakana',
  'Hangul',
  'Devanagari',
  'Thai',
  'Bengali',
  'Tamil',
  'Armenian',
  'Georgian',
  // Every script SpokenLanguage.swift can name a language for must be listed here too, or a take
  // the device recognized loses its language in this check and only an unchanged reply passes.
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Ethiopic',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Khmer',
] as const;

const SCRIPT_TESTS = SCRIPT_NAMES.map(
  (name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')] as const,
);

// The prolonged sound mark (ー) and the halfwidth voicing marks are letters of no script, which kana
// words use constantly; counting them unlisted would leave every Japanese take with one unchecked.
// SpokenLanguage.swift skips the same four scalars, and takes halfwidth kana (U+FF66-FF9F) as kana.
const PROLONGED_SOUND_MARKS = /[\u30FC\uFF70\uFF9E\uFF9F]/gu;
const lettersOf = (text: string): string[] =>
  text.replace(PROLONGED_SOUND_MARKS, '').match(/\p{L}/gu) ?? [];

/** The scripts that have at least one letter in `text`. */
export function scriptsIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const letter of lettersOf(text)) {
    const script = SCRIPT_TESTS.find(([, test]) => test.test(letter));
    if (script) found.add(script[0]);
  }
  return found;
}

/** Whether `text` has a letter in none of the scripts above, which no check here can follow. */
export function hasUnlistedScript(text: string): boolean {
  return lettersOf(text).some((letter) => !SCRIPT_TESTS.some(([, test]) => test.test(letter)));
}

// Hiragana, Katakana and Han are one writing system to a language detector: it names Japanese or
// Chinese once for all three.
const UNSPACED = new Set([
  'Han',
  'Hiragana',
  'Katakana',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Khmer',
]);
const CJK = new Set(['Han', 'Hiragana', 'Katakana']);
const MIN_WORDS_PER_SPACED_SCRIPT = 2;
const MIN_LETTERS_PER_UNSPACED_SCRIPT = 4;

/**
 * How many writing systems the text really speaks in, by the measure the detector uses: a spaced
 * script needs two words, an unspaced one four letters, so one borrowed name doesn't count.
 */
function spokenGroups(text: string): number {
  const letters = new Map<string, number>();
  const words = new Map<string, number>();
  let inWord: string | undefined;
  for (const char of text.replace(PROLONGED_SOUND_MARKS, '')) {
    const script = SCRIPT_TESTS.find(([, test]) => test.test(char))?.[0];
    if (!script) {
      if (!/\p{L}|'|\u2019/u.test(char)) inWord = undefined;
      continue;
    }
    const group = CJK.has(script) ? 'cjk' : script;
    letters.set(group, (letters.get(group) ?? 0) + 1);
    if (inWord !== group) words.set(group, (words.get(group) ?? 0) + 1);
    inWord = group;
  }
  return [...letters.keys()].filter((group) =>
    group === 'cjk' || UNSPACED.has(group)
      ? (letters.get(group) ?? 0) >= MIN_LETTERS_PER_UNSPACED_SCRIPT
      : (words.get(group) ?? 0) >= MIN_WORDS_PER_SPACED_SCRIPT,
  ).length;
}

// A take too short to hold a writing system by the detector's measure still has one language.
function coverageIsPartial(groups: number, languages: number): boolean {
  return groups > languages || languages > Math.max(groups, 1);
}

// The words a take is made of, case-folded: a run of letters in a spaced script is one word (an
// apostrophe inside it stays), and every letter of an unspaced script is its own unit, since those
// scripts have no spaces to cut at. SpokenLanguage.lexicalUnits mirrors this.
function lexicalUnits(text: string): string[] {
  const units: string[] = [];
  let word = '';
  const flush = () => {
    if (word) units.push(word);
    word = '';
  };
  for (const char of text.normalize('NFC').replace(PROLONGED_SOUND_MARKS, '').toLowerCase()) {
    if (/\p{M}/u.test(char)) {
      if (word) word += char;
    } else if (/\p{L}/u.test(char)) {
      const script = SCRIPT_TESTS.find(([, test]) => test.test(char))?.[0];
      if (script && UNSPACED.has(script)) {
        flush();
        units.push(char);
      } else {
        word += char;
      }
    } else if ((char === "'" || char === '\u2019') && word) {
      word += "'";
    } else {
      flush();
    }
  }
  flush();
  return units;
}

// Cleanup fixes punctuation, case, fillers and the odd word; a passage that was translated or
// rewritten brings words the take never held. The detector cannot place a passage it never named,
// so a changed reply with more new words than this budget is not shown to have kept the language.
const NEW_UNIT_ALLOWANCE = 3;
const NEW_UNIT_SHARE = 10;
function replyDriftsFromRaw(raw: string, reply: string): boolean {
  const spoken = new Set(lexicalUnits(raw));
  const replied = lexicalUnits(reply);
  const introduced = replied.filter((unit) => !spoken.has(unit)).length;
  return introduced > Math.max(NEW_UNIT_ALLOWANCE, Math.floor(replied.length / NEW_UNIT_SHARE));
}

export function baseLanguage(code: string): string {
  return code.toLowerCase().split(/[-_]/)[0];
}

export type LanguageVerdict =
  | { ok: true }
  | { ok: false; reason: 'script_missing' | 'language_changed' | 'unverified'; detail: string };

/** Whether a cleaned reply still has every script and every language the take had. */
export function replyKeepsLanguage(input: {
  raw: string;
  reply: string;
  rawLanguages: string[];
  replyLanguages: string[];
}): LanguageVerdict {
  // A letter in a script that isn't listed can be translated away unseen, so only an unchanged
  // reply passes.
  if (hasUnlistedScript(input.raw) || hasUnlistedScript(input.reply)) {
    return input.reply.trim() === input.raw.trim()
      ? { ok: true }
      : { ok: false, reason: 'unverified', detail: 'unlisted_script' };
  }
  const replyScripts = scriptsIn(input.reply);
  const missingScript = [...scriptsIn(input.raw)].find((script) => !replyScripts.has(script));
  if (missingScript) return { ok: false, reason: 'script_missing', detail: missingScript };
  if (input.rawLanguages.length > 0 && input.replyLanguages.length > 0) {
    const kept = new Set(input.replyLanguages.map(baseLanguage));
    const lost = input.rawLanguages.find((code) => !kept.has(baseLanguage(code)));
    if (lost) return { ok: false, reason: 'language_changed', detail: lost };
    // A language the take never had means part of it was translated, even when the rest stayed.
    const had = new Set(input.rawLanguages.map(baseLanguage));
    const introduced = input.replyLanguages.find((code) => !had.has(baseLanguage(code)));
    if (introduced) return { ok: false, reason: 'language_changed', detail: introduced };
    // The detector names languages, not passages. Fewer names than writing systems is a miss, and
    // more names than writing systems means one script holds several languages (or a minority
    // passage of one): either way a changed reply could have translated a passage the list never
    // placed, and equal lists on both sides don't show it kept it. Only an unchanged reply is safe.
    const partial =
      coverageIsPartial(spokenGroups(input.raw), had.size) ||
      coverageIsPartial(spokenGroups(input.reply), kept.size);
    if (partial && input.reply.trim() !== input.raw.trim()) {
      return { ok: false, reason: 'unverified', detail: 'partial_languages' };
    }
    // Detected languages that match on both sides can still hide a passage the detector missed.
    if (input.reply.trim() !== input.raw.trim() && replyDriftsFromRaw(input.raw, input.reply)) {
      return { ok: false, reason: 'unverified', detail: 'lexical_drift' };
    }
    return { ok: true };
  }
  // Without a detected language on both sides nothing shows the reply kept the language, since a
  // same-script translation keeps every script. Only an unchanged reply is safe.
  return input.reply.trim() === input.raw.trim()
    ? { ok: true }
    : { ok: false, reason: 'unverified', detail: 'unverified' };
}

export type LanguageGate =
  | { ok: true; languages: string[] }
  | { ok: false; reason: 'unsupported_language' | 'unverified_language'; detail: string };

/**
 * Before Apple Intelligence cleans a take: every language heard in it must be one the model runs
 * in. No language is special: the answer comes from supportsLocale alone. A take whose language
 * can't be detected, or whose support can't be read, is not cleaned, since nothing could later
 * show the reply kept its language.
 */
export async function gateAppleCleanup(raw: string): Promise<LanguageGate> {
  const languages = await AppleLLM.detectLanguageCodes(raw);
  if (languages.length === 0)
    return { ok: false, reason: 'unverified_language', detail: 'unknown' };
  for (const code of languages) {
    const supported = await AppleLLM.supportsLocale(code);
    if (supported === false) return { ok: false, reason: 'unsupported_language', detail: code };
    if (supported !== true) return { ok: false, reason: 'unverified_language', detail: code };
  }
  return { ok: true, languages };
}

export async function verifyAppleReply(
  raw: string,
  reply: string,
  languages: string[],
): Promise<LanguageVerdict> {
  return replyKeepsLanguage({
    raw,
    reply,
    rawLanguages: languages,
    replyLanguages: await AppleLLM.detectLanguageCodes(reply),
  });
}

export function unsupportedLanguageMessage(code: string): string {
  return `Apple Intelligence doesn't support this take's language (${code}).`;
}

export function languageGateMessage(gate: Extract<LanguageGate, { ok: false }>): string {
  return gate.reason === 'unsupported_language'
    ? unsupportedLanguageMessage(gate.detail)
    : "Apple Intelligence couldn't confirm this take's language.";
}

export function languageCheckMessage(verdict: Extract<LanguageVerdict, { ok: false }>): string {
  if (verdict.reason === 'script_missing')
    return `Apple Intelligence dropped the ${verdict.detail} text from this take.`;
  if (verdict.reason === 'unverified')
    return "Apple Intelligence's reply couldn't be checked against this take's language.";
  return `Apple Intelligence changed this take's language (${verdict.detail}).`;
}

export type SampleOutcome =
  | 'cleaned'
  | 'unchanged'
  | 'other_language'
  | 'script_missing'
  | 'unverified_reply'
  | 'refused';

/** The language screen's Test: classifies one cleanup of a short sample in a picked language. */
export function classifySampleResult(input: {
  sample: string;
  reply: string | undefined;
  verdict: LanguageVerdict | undefined;
}): SampleOutcome {
  if (input.reply === undefined || input.reply.trim() === '') return 'refused';
  if (input.verdict && !input.verdict.ok) {
    if (input.verdict.reason === 'script_missing') return 'script_missing';
    return input.verdict.reason === 'unverified' ? 'unverified_reply' : 'other_language';
  }
  return input.reply.trim() === input.sample.trim() ? 'unchanged' : 'cleaned';
}
