import { SCRIPT_VARIANT_PAIRS } from './chineseScriptVariants';

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
// A number is one token with its sign, currency symbol, separators, exponent, range or fraction
// mark and percent or degree mark, so "-1.5", "20%", "1e-3", "1/2" and "€ 5" can't become "1",
// "20", "1e3", "1-2" or "5" without being noticed.
const CURRENCY = '\\p{Sc}';
const DIGITS = '\\p{N}+(?:[.,٫٬]\\p{N}+)*(?:[eE][+\\-−]?\\p{N}+)?';
const NUMBER = `(?:${CURRENCY}\\s?)?[+\\-−]?(?:${CURRENCY}\\s?)?${DIGITS}(?:\\s?[/:–—\\-−]\\s?${DIGITS})*(?:\\s?[%‰٪％﹪°]|\\s?\\p{Sc}(?!\\s?\\p{N}))?`;
const TOKEN = new RegExp(
  `(?:(?<![\\p{L}\\p{N}])|(?<=\\p{L})(?=[+\\-−]?\\p{Sc}))${NUMBER}|[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{M}])+|\\p{N}+`,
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

// Sounds that carry no meaning in any sentence, as whole units. "um" is left out: it is the
// Portuguese "one" and the German "around", and no punctuation around it shows which it is. Words that are ordinary in some
// language ("er" is German for "he", "ah" and "eh" can be words) are left out, so removing one is
// never taken for removing a filler.
const SPACED_FILLERS = /^(?:uh+|uhm+|erm+|hm+|mm+|äh+m?|ähm|euh+|э+|эм+)$/u;
// Traditional character to its Simplified one.
const SCRIPT_VARIANTS = new Map<string, string>();
for (let i = 0; i < SCRIPT_VARIANT_PAIRS.length; i += 2) {
  SCRIPT_VARIANTS.set(SCRIPT_VARIANT_PAIRS[i], SCRIPT_VARIANT_PAIRS[i + 1]);
}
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
const isNumber = (token: string): boolean => /^[\p{Sc}+-]*\p{N}/u.test(token);
const ALNUM = /[\p{L}\p{N}]/u;
const SENTENCE_BREAK = /[.!?;:…。！？]/u;

// A token stands alone when no letter or digit touches it, so the "um" in "10um" is a unit.
function standalone(src: Source, i: number): boolean {
  const [start, end] = src.spans[i];
  return !ALNUM.test(src.text[start - 1] ?? '') && !ALNUM.test(src.text[end] ?? '');
}

// "mm" or "hm" after a number is a unit, not a hum.
function isUnit(src: Source, i: number): boolean {
  return /^(?:mm|hm)$/u.test(src.words[i]) && i > 0 && isNumber(src.words[i - 1]);
}

// Replaced and replacement must be clearly the same kind of thing: both numbers, or both a
// weekday or month name. Anything else ("absolutely no wait time") may be ordinary wording.
const NAMES = new Set(
  (
    'monday tuesday wednesday thursday friday saturday sunday january february march april may ' +
    'june july august september october november december montag dienstag mittwoch donnerstag ' +
    'freitag samstag sonntag januar februar märz juni juli oktober dezember lundi mardi mercredi ' +
    'jeudi vendredi samedi dimanche lunes martes miércoles jueves viernes sábado domingo'
  ).split(' '),
);
const sameKind = (a: string, b: string | undefined): boolean =>
  b !== undefined && ((isNumber(a) && isNumber(b)) || (NAMES.has(a) && NAMES.has(b)));

// Only a repeated function word is taken for a stutter. Words that are also spoken digits ("um",
// "un", "una", "ein": "O código é um um dois") are left out. A repeated number, name or content word
// ("Enter 1 1 2", "bora bora", "very very cold") may be exactly what was said.
const STUTTER_WORDS = new Set(
  (
    'i a an the and or but so to of in on at we you he she it they is am are was be do that this ' +
    'my your our if as for with ich und der die das ist wir ja je le la les et de il ' +
    'nous vous est el los las y es en yo tú que o os eu e não il lo che di non io ' +
    'и в не я мы он на что это'
  ).split(' '),
);

// True when no sentence break lies in the text between the first and last of these tokens.
function sameSentence(src: Source, first: number, last: number): boolean {
  const a = Math.max(first, 0);
  const b = Math.min(last, src.spans.length - 1);
  return !SENTENCE_BREAK.test(src.text.slice(src.spans[a][0], src.spans[b][1]));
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
      const filler = SPACED_FILLERS.test(words[i]);
      if (!filler || !standalone(src, i) || isUnit(src, i)) return false;
      i++;
    }
  }
  return true;
}

// A spoken correction replaces one word or number with what follows an explicit cue: "Thursday no
// wait Friday". The cue must end the removed run, and the replacement must be clearly of the same
// kind as the word it replaces.
function isCorrection(src: Source, from: number, to: number, kept: boolean): boolean {
  const run = src.words.slice(from, to);
  const cue = CORRECTION_CUES.find((c) => equals(run.slice(-c.length), c));
  if (!kept || !cue || run.length !== cue.length + 1) return false;
  return sameSentence(src, from, to) && sameKind(run[0], src.words[to]);
}

// A repeated single letter may be a spoken code ("Code A A", "Use code I I for entry"), not a
// stutter of the article "a". Only the pronoun "I" is taken for a stutter, and only where the pair
// starts a sentence (not after a colon, which labels a code) and a clear first-person word follows
// in the same sentence ("I I think"). "I I is" or "I I for" may be a code.
const FIRST_PERSON = new Set(
  (
    'think thought believe guess suppose hope wish feel know knew see saw mean meant want need like ' +
    'love hate am was have had will would can could do did should must may might got get ' +
    'll ve don didn'
  ).split(' '),
);
function inCode(src: Source, from: number, to: number): boolean {
  const { words } = src;
  const run = words.slice(from, to);
  const n = run.length;
  const letter = (w: string): boolean => /^\p{L}$/u.test(w);
  if (!run.some(letter)) return false;
  if (run.some((w) => letter(w) && w !== 'i')) return true;
  const start = equals(run, words.slice(from - n, from)) ? from - n : from;
  const end = start + 2 * n;
  if (!equals(words.slice(start, end), [...run, ...run])) return true;
  if (start > 0 && sameSentence(src, start - 1, start)) return true;
  // A colon labels what follows even through an opening quote or bracket.
  if (/:[^\p{L}\p{N}]*$/u.test(src.text.slice(0, src.spans[start][0]))) return true;
  const next = words[end];
  return next === undefined || !FIRST_PERSON.has(next) || !sameSentence(src, end - 1, end);
}

// A quoted span right after a colon ("Passphrase: `uh hello`") is dictated literally: nothing in it
// may be removed or recased, so the reply must carry the same labeled literals, in order and character for character (a copy of the
// text elsewhere in the reply does not count). An apostrophe between letters
// ("don’t") does not close a single curly quote.
const LITERAL_AFTER_COLON =
  /:\s*(?:`([^`]*)`|"([^"]*)"|“([^”]*)”|‘((?:[^’]|(?<=\p{L})’(?=\p{L}))*)’|«([^»]*)»|「([^」]*)」|『([^』]*)』)/gu;
function literals(text: string): Array<{ start: number; end: number; content: string }> {
  return [...text.matchAll(LITERAL_AFTER_COLON)].map((match) => {
    const content = match.find((g, i) => i > 0 && g !== undefined) ?? '';
    const end = match.index + match[0].length;
    return { start: end - content.length - 1, end, content };
  });
}
function touchesLiteral(src: Source, from: number, to: number): boolean {
  const runStart = src.spans[from][0];
  const runEnd = src.spans[to - 1][1];
  return literals(src.text).some((l) => runStart < l.end && runEnd > l.start);
}

// Each labeled literal must come back unchanged, one-to-one and in order, between the reply words that
// the nearest retained transcript words on either side of it matched, and around the words inside it. A quote with the
// same text elsewhere (a hint after a different label, or a symbol like "|" in a later example)
// cannot stand in for an edited one.
function literalsKept(src: Source, out: Source, matched: number[]): boolean {
  const spokenLiterals = literals(src.text);
  const replyLiterals = literals(out.text);
  if (spokenLiterals.length !== replyLiterals.length) return false;
  return spokenLiterals.every((l, k) => {
    const r = replyLiterals[k];
    if (r.content !== l.content) return false;
    const before = src.spans.findLastIndex(
      ([, to], i) => to <= l.start && matched[i] !== undefined,
    );
    const after = src.spans.findIndex(([from], i) => from >= l.end && matched[i] !== undefined);
    const inside = src.spans.flatMap(([from, to], i) =>
      from >= l.start && to <= l.end - 1 ? [matched[i]] : [],
    );
    if (inside.some((m) => m === undefined)) return false;
    if (before >= 0 && r.start < out.spans[matched[before]][1]) {
      return false;
    }
    if (after >= 0 && r.end > out.spans[matched[after]][0]) {
      return false;
    }
    return (
      inside.length === 0 ||
      (r.start <= out.spans[Math.min(...inside)][0] &&
        out.spans[Math.max(...inside)][1] <= r.end - 1)
    );
  });
}

// A removed run is safe when it is only fillers, repeats the words next to it within one
// sentence, or is a spoken correction.
function isSafeRemoval(src: Source, from: number, to: number, kept: boolean): boolean {
  if (touchesLiteral(src, from, to)) return false;
  if (onlyFillers(src, from, to)) return true;
  const run = src.words.slice(from, to);
  const before = src.words.slice(0, from);
  const after = src.words.slice(to);
  const n = run.length;
  if (!run.every((token) => STUTTER_WORDS.has(token))) return isCorrection(src, from, to, kept);
  if (inCode(src, from, to)) return isCorrection(src, from, to, kept);
  if (equals(run, before.slice(-n)) && sameSentence(src, from - n, to - 1)) return true;
  if (equals(run, after.slice(0, n)) && sameSentence(src, from, to + n - 1)) return true;
  const stutter = (token: string): boolean => token === before.at(-1) || token === after[0];
  if (run.every(stutter) && sameSentence(src, from - 1, to)) return true;
  return isCorrection(src, from, to, kept);
}

// Stock on-device cleanup may only remove fillers, repeats and spoken corrections, and fix
// punctuation and case. The reply must therefore be the transcript's tokens in their order, with
// only such runs left out, and must still hold every script the transcript had. A reply that
// translates, rewords, reorders, drops a passage or changes a number keeps the transcript instead.
// That also sends back valid rewrites ("gonna" to "going to", "twenty" to "20") and removals this
// can't recognize as fillers; the transcript is kept whenever it is uncertain. Only with
// `chineseScript`, the saved Simplified or Traditional choice the prompt named, is a Han character
// also accepted when the reply holds its unambiguous variant in that script, one character for one;
// a conversion away from the choice, or of a character with several readings, is not.
export function keepsSpokenWords(
  original: string,
  cleaned: string,
  { chineseScript }: { chineseScript?: 'zh-CN' | 'zh-TW' } = {},
): boolean {
  const src = tokens(original);
  const out = tokens(cleaned);
  const spoken = src.words;
  const reply = out.words;
  const matched: number[] = [];
  let next = 0;
  let runStart = 0;
  const removed = (end: number, kept: boolean): boolean =>
    end === runStart || isSafeRemoval(src, runStart, end, kept);
  const same = (a: string, b: string): boolean =>
    a === b ||
    (chineseScript === 'zh-TW' && SCRIPT_VARIANTS.get(b) === a) ||
    (chineseScript === 'zh-CN' && SCRIPT_VARIANTS.get(a) === b);
  for (const [r, word] of reply.entries()) {
    while (next < spoken.length && !same(spoken[next], word)) next++;
    if (next === spoken.length || !removed(next, true)) return false;
    matched[next] = r;
    next++;
    runStart = next;
  }
  if (!removed(spoken.length, false)) return false;
  if (!literalsKept(src, out, matched)) return false;
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
