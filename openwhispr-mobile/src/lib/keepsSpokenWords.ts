const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー';
// A number is one token with its sign, currency symbol, separators, exponent and percent or degree
// mark, so "-1.5", "20%" and "1e-3" can't become "1", "20" or "1e3" without being noticed.
const CURRENCY = '[$€£¥]';
const NUMBER = `${CURRENCY}?[+\\-−]?${CURRENCY}?\\p{N}+(?:[.,]\\p{N}+)*(?:[eE][+\\-−]?\\p{N}+)?[%‰٪％﹪°$€£¥]?`;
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
// "um" is the Portuguese word for "a" or "one", so an occurrence is a filler only when a comma,
// dash or full stop follows it.
const UM = /(?<![\p{L}\p{N}])um(?![\p{L}\p{N}])(\s*[,.…—–-])?/giu;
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
// splits exactly into listed fillers. umOk says which tokens of the transcript are a hesitating "um".
function onlyFillers(spoken: string[], from: number, to: number, umOk: boolean[]): boolean {
  let i = from;
  while (i < to) {
    if (isCjk(spoken[i])) {
      let end = i;
      while (end < to && isCjk(spoken[end])) end++;
      let rest = spoken.slice(i, end).join('');
      while (rest) {
        const filler = CJK_FILLERS.find((f) => rest.startsWith(f));
        if (!filler) return false;
        rest = rest.slice(filler.length);
      }
      i = end;
    } else {
      if (!(SPACED_FILLERS.test(spoken[i]) || umOk[i])) return false;
      i++;
    }
  }
  return true;
}

// A spoken correction replaces one to three words with what follows an explicit cue: "Thursday no
// wait Friday". The cue must end the removed run, and the replacement must be of the same kind (a
// word for a word, a number for a number).
function isCorrection(run: string[], kept: boolean, next: string | undefined): boolean {
  if (!kept || run.length < 3 || run.length > MAX_REPLACED_TOKENS + 2) return false;
  const cue = CORRECTION_CUES.find((c) => equals(run.slice(-c.length), c));
  if (!cue) return false;
  const replaced = run.slice(0, run.length - cue.length);
  return (
    replaced.length >= 1 &&
    replaced.length <= MAX_REPLACED_TOKENS &&
    isNumber(replaced[0]) === isNumber(next ?? '')
  );
}

// A removed run is safe when it is only fillers, repeats the words next to it, or is a spoken
// correction.
function isSafeRemoval(
  spoken: string[],
  from: number,
  to: number,
  kept: boolean,
  umOk: boolean[],
): boolean {
  const run = spoken.slice(from, to);
  if (onlyFillers(spoken, from, to, umOk)) return true;
  const before = spoken.slice(0, from);
  const after = spoken.slice(to);
  const n = run.length;
  if (equals(run, before.slice(-n)) || equals(run, after.slice(0, n))) return true;
  const stutter = (token: string): boolean => token === before.at(-1) || token === after[0];
  if (run.every(stutter)) return true;
  return isCorrection(run, kept, after[0]);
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
  const hesitations = [...original.normalize('NFC').matchAll(UM)].map((m) => Boolean(m[1]));
  let ums = 0;
  const umOk = spoken.map((token) => token === 'um' && hesitations[ums++] === true);
  const removed = (end: number, kept: boolean): boolean =>
    end === runStart || isSafeRemoval(spoken, runStart, end, kept, umOk);
  for (const word of reply) {
    while (next < spoken.length && spoken[next] !== word) next++;
    if (next === spoken.length || !removed(next, true)) return false;
    next++;
    runStart = next;
  }
  if (!removed(spoken.length, false)) return false;
  return SCRIPTS.every((script) => !script.test(original) || script.test(cleaned));
}
