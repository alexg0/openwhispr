/** Finds each script's read in one memo's word timings. Times are seconds. */
export interface Word {
  text: string;
  start: number;
  end: number;
}

export interface Silence {
  start: number;
  end: number;
}

export interface ScriptText {
  id: number;
  title: string;
  script: string;
}

export interface Read {
  scriptId: number;
  start: number;
  end: number;
  /** Share of the script's words the aligner heard in this take. */
  match: number;
  takes: number;
}

// A take heard worse than this is a fragment or another script, not a read of this one.
const MIN_MATCH = 0.45;
// Room left around speech when a cut falls next to a pause, so no first sound is clipped.
const PAD = 0.25;

const plain = (text: string): string =>
  text
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const NUMBER =
  /^(\d+(st|nd|rd|th)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(thir|four|fif|six|seven|eigh|nine)teen(th)?|(twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|first|second|third|fifth|ninth|twelfth|nineteenth)$/;

// A model may write "three forty five" as "3:45", so a run of numbers matches as one item, whatever
// its spelling. A pause ends the run: the next script's spoken title begins with a number.
const asKey = (text: string): string => (NUMBER.test(plain(text)) ? '#' : plain(text));

function joinNumbers(words: Word[]): Word[] {
  const units: Word[] = [];
  for (const word of words) {
    const text = asKey(word.text);
    const previous = units[units.length - 1];
    if (text === '#' && previous?.text === '#' && word.start - previous.end < 0.8) {
      previous.end = word.end;
    } else units.push({ ...word, text });
  }
  return units;
}

const wordsOf = (text: string): string[] =>
  text
    .split(/\s+/)
    .map(asKey)
    .filter((key, n, keys) => key && !(key === '#' && keys[n - 1] === '#'));

interface Take {
  first: number;
  last: number;
  matched: number;
  leading: number;
  trailing: number;
}

// Aligns the whole script against any stretch of the memo: memo words before and after cost nothing.
function bestTake(script: string[], memo: (string | null)[]): Take | null {
  const score = [new Array<number>(memo.length + 1).fill(0)];
  for (let i = 1; i <= script.length; i++) {
    score.push([-i]);
    for (let j = 1; j <= memo.length; j++) {
      const same = script[i - 1] === memo[j - 1];
      score[i][j] = Math.max(
        score[i - 1][j - 1] + (same ? 2 : memo[j - 1] === null ? -100 : -1.5),
        score[i - 1][j] - 1,
        score[i][j - 1] - 1,
      );
    }
  }
  let j = score[script.length].indexOf(Math.max(...score[script.length]));
  let i = script.length;
  const pairs: [number, number][] = [];
  while (i > 0 && j > 0) {
    const same = script[i - 1] === memo[j - 1];
    const diagonal = same ? 2 : memo[j - 1] === null ? -100 : -1.5;
    if (score[i][j] === score[i - 1][j - 1] + diagonal) {
      if (same) pairs.unshift([i - 1, j - 1]);
      i--;
      j--;
    } else if (score[i][j] === score[i - 1][j] - 1) i--;
    else j--;
  }
  if (pairs.length === 0) return null;
  return {
    first: pairs[0][1],
    last: pairs[pairs.length - 1][1],
    matched: pairs.length,
    leading: pairs[0][0],
    trailing: script.length - 1 - pairs[pairs.length - 1][0],
  };
}

// The longest pause between two moments, if the recording has one there.
function pauseBetween(silences: Silence[], from: number, to: number): Silence | undefined {
  return silences
    .map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, to) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => b.end - b.start - (a.end - a.start))[0];
}

export function findReads(timed: Word[], silences: Silence[], scripts: ScriptText[]): Read[] {
  const words = joinNumbers(timed);
  const heard = words.map((w) => w.text);
  // '#' stops an edge too: every spoken title opens with its number.
  const titleWords = new Set(['#', ...scripts.flatMap((s) => wordsOf(s.title))]);
  const reads: Read[] = [];

  for (const script of scripts) {
    const expected = wordsOf(script.script);
    const memo: (string | null)[] = [...heard];
    const takes: Take[] = [];
    for (;;) {
      const take = bestTake(expected, memo);
      if (!take || take.matched / expected.length < MIN_MATCH) break;
      takes.push(take);
      memo.fill(null, take.first, take.last + 1);
    }
    if (takes.length === 0) continue;
    const take = takes.reduce((latest, next) => (next.first > latest.first ? next : latest));

    // Misheard script words at either edge belong to the read; spoken titles do not.
    let first = take.first;
    for (let n = 0; n < take.leading && first > 0 && !titleWords.has(heard[first - 1]); n++) {
      if (words[first].start - words[first - 1].end > 1) break;
      first--;
    }
    let last = take.last;
    for (let n = 0; n < take.trailing && last + 1 < words.length; n++) {
      if (titleWords.has(heard[last + 1]) || words[last + 1].start - words[last].end > 1) break;
      last++;
    }

    // The pause, not the nearest word, sets the cut: a filler the aligner dropped sits between them.
    const from = first > 0 ? words[first - 1].end : 0;
    const before = pauseBetween(silences, from, words[first].start);
    const start = before
      ? Math.max(from, before.end - PAD)
      : Math.max(from, (from + words[first].start) / 2, words[first].start - PAD);
    const to = last + 1 < words.length ? words[last + 1].start : words[last].end + PAD;
    const after = pauseBetween(silences, words[last].end, to);
    const end = after
      ? Math.min(to, after.start + PAD)
      : Math.min((words[last].end + to) / 2, words[last].end + PAD);

    reads.push({
      scriptId: script.id,
      start,
      end,
      match: take.matched / expected.length,
      takes: takes.length,
    });
  }
  return reads;
}

/** The pauses ffmpeg's silencedetect filter printed. */
export function parseSilences(log: string): Silence[] {
  const silences: Silence[] = [];
  let start: number | null = null;
  for (const [, edge, value] of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (edge === 'start') start = Math.max(0, Number(value));
    else if (start !== null) {
      silences.push({ start, end: Number(value) });
      start = null;
    }
  }
  return silences;
}
