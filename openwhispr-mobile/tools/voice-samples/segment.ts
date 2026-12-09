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
  /** Partial attempts at this script that were left out. */
  partial: number;
  /** Script words at the take's edges that nothing in the memo accounts for. */
  missingEdges: number;
}

// A take is a read when the aligner heard this share of the script, and no less than
// NEAR_BEST of what it heard in the fullest take. Less than that, down to FRAGMENT, is a partial
// attempt: it is counted and never cut.
const MIN_MATCH = 0.7;
const NEAR_BEST = 0.8;
const FRAGMENT = 0.4;
// Of those, the take with the fewest script words missing at its edges is the read, and the latest
// of equals. A take with more than this many missing at an edge, with no memo words to be them
// misheard started late or stopped early, and is partial.
const EDGE_SLACK = 2;
// A take never spans a pause this long, or a spoken title.
const TAKE_BREAK = 3;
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

// The cost of a memo position no take may cross: a take break, or a take already found.
const BLOCKED = -1000;

// Aligns the whole script against any stretch of the memo: memo words before and after cost nothing.
function bestTake(script: string[], memo: (string | null)[]): Take | null {
  const score = [new Array<number>(memo.length + 1).fill(0)];
  for (let i = 1; i <= script.length; i++) {
    score.push([-i]);
    for (let j = 1; j <= memo.length; j++) {
      const same = script[i - 1] === memo[j - 1];
      score[i][j] = Math.max(
        score[i - 1][j - 1] + (same ? 2 : memo[j - 1] === null ? BLOCKED : -1.5),
        score[i - 1][j] - 1,
        score[i][j - 1] + (memo[j - 1] === null ? BLOCKED : -1),
      );
    }
  }
  let j = score[script.length].indexOf(Math.max(...score[script.length]));
  let i = script.length;
  const pairs: [number, number][] = [];
  while (i > 0 && j > 0) {
    const same = script[i - 1] === memo[j - 1];
    const diagonal = same ? 2 : memo[j - 1] === null ? BLOCKED : -1.5;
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

  // What the aligner sees: the memo's words with a gap (null) at each take break.
  const titleOpeners = new Set(scripts.map((s) => wordsOf(s.title)[0]));
  const aligned: (string | null)[] = [];
  const wordAt: number[] = [];
  words.forEach((word, n) => {
    const title = word.text === '#' && titleOpeners.has(heard[n + 1]);
    if (n > 0 && (title || word.start - words[n - 1].end >= TAKE_BREAK)) {
      aligned.push(null);
      wordAt.push(-1);
    }
    aligned.push(word.text);
    wordAt.push(n);
  });

  // Misheard script words at either edge belong to the take; spoken titles do not.
  const widen = (take: Take) => {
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
    const before = take.leading - (take.first - first);
    const after = take.trailing - (last - take.last);
    if (before > EDGE_SLACK || after > EDGE_SLACK) return null;
    return { ...take, first, last, missing: before + after };
  };

  for (const script of scripts) {
    const expected = wordsOf(script.script);
    const memo = [...aligned];
    const attempts: Take[] = [];
    for (;;) {
      const take = bestTake(expected, memo);
      if (!take || take.matched / expected.length < FRAGMENT) break;
      attempts.push({ ...take, first: wordAt[take.first], last: wordAt[take.last] });
      memo.fill(null, take.first, take.last + 1);
    }
    // A take cut short at an edge is set aside first, so it cannot raise the bar for the others.
    const complete = attempts.map(widen).filter((t) => t !== null);
    const fullest = Math.max(0, ...complete.map((t) => t.matched));
    const takes = complete.filter(
      (t) => t.matched >= MIN_MATCH * expected.length && t.matched >= NEAR_BEST * fullest,
    );
    if (takes.length === 0) continue;
    const [take] = [...takes].sort((a, b) => a.missing - b.missing || b.first - a.first);
    const { first, last } = take;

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
      partial: attempts.length - takes.length,
      missingEdges: take.missing,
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
