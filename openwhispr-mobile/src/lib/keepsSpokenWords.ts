const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
// A signed or decimal number is one token, so "-1.5" can't become "1" without being noticed.
const TOKEN = new RegExp(
  `(?<![\\p{L}\\p{N}])[+\\-−]?\\p{N}+(?:[.,]\\p{N}+)*|[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{M}])+|\\p{N}+`,
  'gu',
);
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

// Sounds that carry no meaning in any sentence. Removing a word that isn't one of these, or a
// repeat or a spoken correction, changes what was said.
const FILLERS = new RegExp(
  `^(?:${[
    'um+',
    'uh+',
    'uhm+',
    'er+m?',
    'hmm+',
    'mm+',
    'ah+',
    'eh+',
    'äh+m?',
    'ähm',
    'euh+',
    'э+',
    'эм+',
    'えーと',
    'えっと',
    'えー',
    'あー',
    'あのー',
    'うーん',
    'そのー',
    '嗯',
    '呃',
  ].join('|')})+$`,
  'u',
);
const CORRECTION_MARKERS = new Set([
  'no',
  'wait',
  'sorry',
  'actually',
  'scratch',
  'nein',
  'warte',
  'non',
  'нет',
  'постой',
  'nee',
]);
const MAX_CORRECTION_TOKENS = 8;

// Unspaced Han and kana are one token per character, since a Japanese or Chinese sentence has no
// spaces to split on; everything else is a run of letters or a number.
function tokens(text: string): string[] {
  return text.normalize('NFC').toLowerCase().match(TOKEN) ?? [];
}

function equals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

// A removed run is safe when it is only fillers, repeats the words next to it, or is a spoken
// correction (it contains a marker such as "no" or "wait" and a kept word follows it).
function isSafeRemoval(run: string[], before: string[], after: string[], kept: boolean): boolean {
  if (FILLERS.test(run.join(''))) return true;
  const n = run.length;
  if (equals(run, before.slice(-n)) || equals(run, after.slice(0, n))) return true;
  const stutter = (token: string): boolean => token === before.at(-1) || token === after[0];
  if (run.every(stutter)) return true;
  return kept && n <= MAX_CORRECTION_TOKENS && run.some((token) => CORRECTION_MARKERS.has(token));
}

// Stock on-device cleanup may only remove fillers, repeats and spoken corrections, and fix
// punctuation and case. The reply must therefore be the transcript's tokens in their order, with
// only such runs left out, and must still hold every script the transcript had. A reply that
// translates, rewords, reorders, drops a passage or changes a number keeps the transcript instead.
// That also sends back valid rewrites ("gonna" to "going to", "twenty" to "20", Simplified to
// Traditional characters, which can't be verified without a conversion table) and removals this
// can't recognize as fillers; the transcript is kept whenever it is uncertain.
export function keepsSpokenWords(original: string, cleaned: string): boolean {
  const spoken = tokens(original);
  const reply = tokens(cleaned);
  let next = 0;
  let runStart = 0;
  const removed = (end: number, kept: boolean): boolean =>
    end === runStart ||
    isSafeRemoval(spoken.slice(runStart, end), spoken.slice(0, runStart), spoken.slice(end), kept);
  for (const word of reply) {
    while (next < spoken.length && spoken[next] !== word) next++;
    if (next === spoken.length || !removed(next, true)) return false;
    next++;
    runStart = next;
  }
  if (!removed(spoken.length, false)) return false;
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
