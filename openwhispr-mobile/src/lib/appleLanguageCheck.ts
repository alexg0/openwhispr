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

// The prolonged sound mark (ー) is a letter of no script, which kana words use constantly; counting it
// unlisted would leave every Japanese take with one unchecked. SpokenLanguage.swift skips it too.
const PROLONGED_SOUND_MARKS = /[\u30FC\uFF70]/gu;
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
