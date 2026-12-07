const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
const TOKEN = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{M}])+|\\p{N}+`, 'gu');
const HAN = /^\p{Script=Han}$/u;
const SCRIPTS = [
  'Latin',
  'Cyrillic',
  'Greek',
  'Arabic',
  'Hebrew',
  'Devanagari',
  'Thai',
  'Hangul',
  'Han',
  'Hiragana',
  'Katakana',
].map((name) => new RegExp(`\\p{Script=${name}}`, 'u'));

// Unspaced Han and kana are one token per character, since a Japanese or Chinese sentence has no
// spaces to split on; everything else is a run of letters or a run of digits.
function tokens(text: string): string[] {
  return text.normalize('NFC').toLowerCase().match(TOKEN) ?? [];
}

// Stock on-device cleanup may only remove fillers, repeats and spoken corrections, and fix
// punctuation and case. The reply must therefore be the transcript's tokens in their order with
// some left out, and must still hold every script the transcript had, so a reply that translates,
// rewords, reorders, changes a number or drops a whole passage keeps the transcript instead.
// This also rejects valid rewrites such as "gonna" to "going to" or "twenty" to "20"; that is
// accepted so that translation never gets through. `chineseScriptChoice` is set when the user
// picked Simplified or Traditional: converting characters can't be verified without a conversion
// table, so Han characters then match any Han character and only the rest is held to the words.
export function keepsSpokenWords(
  original: string,
  cleaned: string,
  options: { chineseScriptChoice?: boolean } = {},
): boolean {
  const spoken = tokens(original);
  const reply = tokens(cleaned);
  const same = (a: string, b: string): boolean =>
    a === b || (!!options.chineseScriptChoice && HAN.test(a) && HAN.test(b));
  let next = 0;
  for (const word of reply) {
    while (next < spoken.length && !same(spoken[next], word)) next++;
    if (next === spoken.length) return false;
    next++;
  }
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
