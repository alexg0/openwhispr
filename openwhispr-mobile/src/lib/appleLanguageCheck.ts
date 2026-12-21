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
] as const;

const SCRIPT_TESTS = SCRIPT_NAMES.map(
  (name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')] as const,
);

/** The scripts that have at least one letter in `text`. */
export function scriptsIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const letter of text.match(/\p{L}/gu) ?? []) {
    const script = SCRIPT_TESTS.find(([, test]) => test.test(letter));
    if (script) found.add(script[0]);
  }
  return found;
}

export function baseLanguage(code: string): string {
  return code.toLowerCase().split(/[-_]/)[0];
}

function letterBigrams(text: string): Set<string> {
  const letters = (text.toLowerCase().match(/\p{L}/gu) ?? []).join('');
  const pairs = new Set<string>();
  for (let index = 0; index + 1 < letters.length; index += 1)
    pairs.add(letters.slice(index, index + 2));
  return pairs;
}

// With no detected language the reply is trusted only when it still holds most of what was said,
// since a same-script translation (Spanish to English) keeps every script and shares few letters.
const MIN_PRESERVED_LETTER_PAIRS = 0.6;

function preservesWording(raw: string, reply: string): boolean {
  const rawPairs = letterBigrams(raw);
  if (rawPairs.size === 0) return true;
  const replyPairs = letterBigrams(reply);
  let kept = 0;
  for (const pair of rawPairs) if (replyPairs.has(pair)) kept += 1;
  return kept / rawPairs.size >= MIN_PRESERVED_LETTER_PAIRS;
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
  const replyScripts = scriptsIn(input.reply);
  const missingScript = [...scriptsIn(input.raw)].find((script) => !replyScripts.has(script));
  if (missingScript) return { ok: false, reason: 'script_missing', detail: missingScript };
  if (input.rawLanguages.length > 0 && input.replyLanguages.length > 0) {
    const kept = new Set(input.replyLanguages.map(baseLanguage));
    const lost = input.rawLanguages.find((code) => !kept.has(baseLanguage(code)));
    if (lost) return { ok: false, reason: 'language_changed', detail: lost };
    return { ok: true };
  }
  // Detection was unsure (or an older native build has none): preservation must be shown instead.
  return preservesWording(input.raw, input.reply)
    ? { ok: true }
    : { ok: false, reason: 'unverified', detail: 'unverified' };
}

export type LanguageGate =
  | { ok: true; languages: string[] }
  | { ok: false; reason: 'unsupported_language'; detail: string };

/**
 * Before Apple Intelligence cleans a take: every language heard in it must be one the model runs
 * in. No language is special: the answer comes from supportsLocale alone. When detection is unsure,
 * the take is judged by its scripts afterwards, since there is no language to ask about.
 */
export async function gateAppleCleanup(raw: string): Promise<LanguageGate> {
  const languages = await AppleLLM.detectLanguageCodes(raw);
  for (const code of languages) {
    const supported = await AppleLLM.supportsLocale(code);
    if (supported === false) return { ok: false, reason: 'unsupported_language', detail: code };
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

export function languageCheckMessage(verdict: Extract<LanguageVerdict, { ok: false }>): string {
  if (verdict.reason === 'script_missing')
    return `Apple Intelligence dropped the ${verdict.detail} text from this take.`;
  if (verdict.reason === 'unverified')
    return "Apple Intelligence's reply couldn't be checked against this take's language.";
  return `Apple Intelligence changed this take's language (${verdict.detail}).`;
}

export type SampleOutcome = 'cleaned' | 'unchanged' | 'other_language' | 'refused';

/** The language screen's Test: classifies one cleanup of a short sample in a picked language. */
export function classifySampleResult(input: {
  sample: string;
  reply: string | undefined;
  verdict: LanguageVerdict | undefined;
}): SampleOutcome {
  if (input.reply === undefined || input.reply.trim() === '') return 'refused';
  if (input.verdict && !input.verdict.ok) return 'other_language';
  return input.reply.trim() === input.sample.trim() ? 'unchanged' : 'cleaned';
}
