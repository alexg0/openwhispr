const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
// A number is one token with its sign, currency symbol, separators, exponent, range or fraction
// mark and percent or degree mark, so "-1.5", "20%", "1e-3", "1/2" and "€ 5" can't become "1",
// "20", "1e3", "1-2" or "5" without being noticed.
const CURRENCY = '[$€£¥]';
const DIGITS = '\\p{N}+(?:[.,]\\p{N}+)*(?:[eE][+\\-−]?\\p{N}+)?';
const NUMBER = `(?:${CURRENCY}\\s?)?[+\\-−]?(?:${CURRENCY}\\s?)?${DIGITS}(?:[/:–—\\-−]${DIGITS})*[%‰٪％﹪°$€£¥]?`;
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
const CJK_FILLERS = ['えーと', 'えっと', 'あのー', 'そのー', 'うーん', 'えー', 'あー', '嗯', '呃'];
// Only an explicit retraction cue after the replaced words makes a removal a correction. A bare
// "no" or "actually" is ordinary speech ("absolutely no thanks").
const CORRECTION_CUES = [
  ['no', 'wait'],
  ['no', 'sorry'],
  ['no', 'actually'],
  ['sorry', 'no'],
  ['scratch', 'that'],
  ['nein', 'warte'],
  ['non', 'attends'],
  ['нет', 'постой'],
];
const MAX_REPLACED_TOKENS = 3;

// The transcript's tokens with their positions in its text, so a decision about a token can read
// the punctuation and letters around it.
interface Source {
  text: string;
  words: string[];
  spans: Array<[number, number]>;
}

// Unspaced Han and kana are one token per character, since a Japanese or Chinese sentence has no
// spaces to split on; everything else is a run of letters or a number.
function tokens(raw: string): Source {
  const text = raw.normalize('NFC');
  const words: string[] = [];
  const spans: Array<[number, number]> = [];
  for (const m of text.matchAll(TOKEN)) {
    words.push(m[0].toLowerCase().replace(/\s/gu, '').replace(/−/gu, '-'));
    spans.push([m.index, m.index + m[0].length]);
  }
  return { text, words, spans };
}

function equals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

const isCjk = (token: string): boolean => new RegExp(`^[${CJK}]$`, 'u').test(token);
const isNumber = (token: string): boolean => /^[$€£¥+-]*\p{N}/u.test(token);
const ALNUM = /[\p{L}\p{N}]/u;
const SENTENCE_BREAK = /[.!?;:…。！？]/u;

// A token stands alone when no letter or digit touches it, so the "um" in "10um" is a unit.
function standalone(src: Source, i: number): boolean {
  const [start, end] = src.spans[i];
  return !ALNUM.test(src.text[start - 1] ?? '') && !ALNUM.test(src.text[end] ?? '');
}

// "um" is the Portuguese word for "a" or "one", so it is a filler only when a comma, dash or full
// stop follows it.
function isHesitation(src: Source, i: number): boolean {
  return /^\s*[,.…—–-]/u.test(src.text.slice(src.spans[i][1]));
}

// Every token is a complete filler unit: a standalone spaced word, or a run of kana and Han that
// splits exactly into listed fillers.
function onlyFillers(src: Source, from: number, to: number): boolean {
  const { words } = src;
  let i = from;
  while (i < to) {
    if (isCjk(words[i])) {
      let end = i;
      while (end < to && isCjk(words[end])) end++;
      let rest = words.slice(i, end).join('');
      while (rest) {
        const filler = CJK_FILLERS.find((f) => rest.startsWith(f));
        if (!filler) return false;
        rest = rest.slice(filler.length);
      }
      i = end;
    } else {
      const filler = SPACED_FILLERS.test(words[i]) || (words[i] === 'um' && isHesitation(src, i));
      if (!filler || !standalone(src, i)) return false;
      i++;
    }
  }
  return true;
}

// A spoken correction replaces one to three words with what follows an explicit cue: "Thursday no
// wait Friday". The cue must end the removed run, and the replacement must be of the same kind (a
// word for a word, a number for a number).
function isCorrection(src: Source, from: number, to: number, kept: boolean): boolean {
  const run = src.words.slice(from, to);
  if (!kept || run.length < 3 || run.length > MAX_REPLACED_TOKENS + 2) return false;
  const cue = CORRECTION_CUES.find((c) => equals(run.slice(-c.length), c));
  if (!cue) return false;
  const replaced = run.length - cue.length;
  const sentence = src.text.slice(src.spans[from][0], src.spans[to - 1][1]);
  return (
    replaced >= 1 &&
    replaced <= MAX_REPLACED_TOKENS &&
    !SENTENCE_BREAK.test(sentence) &&
    isNumber(run[0]) === isNumber(src.words[to] ?? '')
  );
}

// A removed run is safe when it is only fillers, repeats the words next to it, or is a spoken
// correction.
function isSafeRemoval(src: Source, from: number, to: number, kept: boolean): boolean {
  if (onlyFillers(src, from, to)) return true;
  const run = src.words.slice(from, to);
  const before = src.words.slice(0, from);
  const after = src.words.slice(to);
  const n = run.length;
  if (equals(run, before.slice(-n)) || equals(run, after.slice(0, n))) return true;
  const stutter = (token: string): boolean => token === before.at(-1) || token === after[0];
  if (run.every(stutter)) return true;
  return isCorrection(src, from, to, kept);
}

// Stock on-device cleanup may only remove fillers, repeats and spoken corrections, and fix
// punctuation and case. The reply must therefore be the transcript's tokens in their order, with
// only such runs left out, and must still hold every script the transcript had. A reply that
// translates, rewords, reorders, drops a passage or changes a number keeps the transcript instead.
// That also sends back valid rewrites ("gonna" to "going to", "twenty" to "20", Simplified to
// Traditional characters, which can't be verified without a conversion table) and removals this
// can't recognize as fillers; the transcript is kept whenever it is uncertain.
export function keepsSpokenWords(original: string, cleaned: string): boolean {
  const src = tokens(original);
  const spoken = src.words;
  const reply = tokens(cleaned).words;
  let next = 0;
  let runStart = 0;
  const removed = (end: number, kept: boolean): boolean =>
    end === runStart || isSafeRemoval(src, runStart, end, kept);
  for (const word of reply) {
    while (next < spoken.length && spoken[next] !== word) next++;
    if (next === spoken.length || !removed(next, true)) return false;
    next++;
    runStart = next;
  }
  if (!removed(spoken.length, false)) return false;
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
