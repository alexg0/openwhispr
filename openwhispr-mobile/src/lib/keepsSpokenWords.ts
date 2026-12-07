const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
// A number is one token with its sign, currency symbol, separators, exponent and percent or degree
// mark, so "-1.5", "20%" and "1e-3" can't become "1", "20" or "1e3" without being noticed.
const NUMBER = '[$€£¥]?[+\\-−]?\\p{N}+(?:[.,]\\p{N}+)*(?:[eE][+\\-−]?\\p{N}+)?[%‰°]?';
const TOKEN = new RegExp(
  `(?<![\\p{L}\\p{N}])${NUMBER}|[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{M}])+|\\p{N}+`,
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

// Sounds that carry no meaning in any sentence, as whole units. Words that are ordinary in some
// language ("er" is German for "he", "ah" and "eh" can be words) are left out, so removing one is
// never taken for removing a filler.
const SPACED_FILLERS = /^(?:uh+|uhm+|erm+|hm+|mm+|äh+m?|ähm|euh+|э+|эм+)$/u;
// "um" is the Portuguese word for "a" or "one", so it counts only where it reads as hesitation.
const UM_HESITATION = /(?:^|[.!?]\s*)um\b|\bum\s*[,.…—–-]/iu;
const CJK_FILLERS = ['えーと', 'えっと', 'あのー', 'そのー', 'うーん', 'えー', 'あー', '嗯', '呃'];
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
const MAX_REPLACED_TOKENS = 3;

// Unspaced Han and kana are one token per character, since a Japanese or Chinese sentence has no
// spaces to split on; everything else is a run of letters or a number.
function tokens(text: string): string[] {
  return text.normalize('NFC').toLowerCase().match(TOKEN) ?? [];
}

function equals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

const isCjk = (token: string): boolean => new RegExp(`^[${CJK}]$`, 'u').test(token);
const isNumber = (token: string): boolean => /^[$€£¥+\-−]?\p{N}/u.test(token);

// Every token is a complete filler unit: a spaced word on its own, or a run of kana and Han that
// splits exactly into listed fillers.
function onlyFillers(run: string[], allowUm: boolean): boolean {
  let i = 0;
  while (i < run.length) {
    if (isCjk(run[i])) {
      let end = i;
      while (end < run.length && isCjk(run[end])) end++;
      let rest = run.slice(i, end).join('');
      while (rest) {
        const filler = CJK_FILLERS.find((f) => rest.startsWith(f));
        if (!filler) return false;
        rest = rest.slice(filler.length);
      }
      i = end;
    } else {
      if (!(SPACED_FILLERS.test(run[i]) || (allowUm && run[i] === 'um'))) return false;
      i++;
    }
  }
  return true;
}

// A spoken correction replaces one to three words with what follows the marker: "Thursday no wait
// Friday". A marker with nothing before it in the run ("we have no evidence"), more than one
// replaced span, or a replacement of another kind (a word for a number) is not one.
function isCorrection(run: string[], kept: boolean): boolean {
  const first = run.findIndex((token) => CORRECTION_MARKERS.has(token));
  if (!kept || first < 1 || first > MAX_REPLACED_TOKENS) return false;
  return run.slice(first).every((token) => CORRECTION_MARKERS.has(token));
}

// A removed run is safe when it is only fillers, repeats the words next to it, or is a spoken
// correction.
function isSafeRemoval(
  run: string[],
  before: string[],
  after: string[],
  kept: boolean,
  allowUm: boolean,
): boolean {
  if (onlyFillers(run, allowUm)) return true;
  const n = run.length;
  if (equals(run, before.slice(-n)) || equals(run, after.slice(0, n))) return true;
  const stutter = (token: string): boolean => token === before.at(-1) || token === after[0];
  if (run.every(stutter)) return true;
  return isCorrection(run, kept) && isNumber(run[0]) === isNumber(after[0] ?? '');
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
  const allowUm = UM_HESITATION.test(original);
  const removed = (end: number, kept: boolean): boolean =>
    end === runStart ||
    isSafeRemoval(
      spoken.slice(runStart, end),
      spoken.slice(0, runStart),
      spoken.slice(end),
      kept,
      allowUm,
    );
  for (const word of reply) {
    while (next < spoken.length && spoken[next] !== word) next++;
    if (next === spoken.length || !removed(next, true)) return false;
    next++;
    runStart = next;
  }
  if (!removed(spoken.length, false)) return false;
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
