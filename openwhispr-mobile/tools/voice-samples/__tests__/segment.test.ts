/**
 * Intent: one recording of titles and scripts is cut into one read per script, without the titles,
 * keeping the last take.
 */
import { findReads, parseSilences, type Word } from '../segment';
import spec from '../scripts.json';
import memo from './synthetic-memo.json';

const silences = parseSilences(memo.silenceLog);

const cut = (words: Word[]) => findReads(words, silences, spec.scripts);

const heardIn = (words: Word[], read: { start: number; end: number }) =>
  words
    .filter((w) => (w.start + w.end) / 2 > read.start && (w.start + w.end) / 2 < read.end)
    .map((w) => w.text);

it('cuts each script from its first word to its last, leaving the spoken titles out', () => {
  const edges = cut(memo.words).map((read) => {
    const heard = heardIn(memo.words, read);
    return [read.scriptId, heard.slice(0, 2).join(' '), heard.slice(-2).join(' ')];
  });

  // The model wrote script 2's numbers as "3:45", "$236.50" and "555-0142".
  expect(edges).toEqual([
    [1, 'David asked', 'handier parts.'],
    [2, 'The meeting', 'at 555-0142.'],
    [3, 'Um, so,', 'it yet.'],
    [4, 'Here is', 'for you.'],
    [5, 'Running late,', 'for me.'],
  ]);
});

it('keeps the last of two takes', () => {
  const [first] = cut(memo.words);
  const takes = memo.words.filter((w) => w.text === 'David');

  expect(first.takes).toBe(2);
  expect(first.start).toBeGreaterThan(takes[0].end);
  expect(first.start).toBeLessThanOrEqual(takes[1].start);
});

it('keeps an opening filler the aligner did not write down', () => {
  const um = memo.words.find((w) => w.text === 'Um,')!;
  const read = cut(memo.words.filter((w) => w !== um)).find((r) => r.scriptId === 3)!;

  expect(read.start).toBeLessThanOrEqual(um.start);
});

it('reports no read for a script that was not recorded', () => {
  const lastTitle = memo.words.findIndex((w, n) => w.text === 'Running' && n > 0) - 3;
  const reads = cut(memo.words.slice(0, lastTitle));

  expect(reads.map((r) => r.scriptId)).toEqual([1, 2, 3, 4]);
});

// Script 2 as the synthetic voice read it, from "The meeting" to "at 555-0142."
const scriptTwo = () => {
  const first = memo.words.findIndex((w) => w.text === 'The');
  const last = memo.words.findIndex((w) => w.text === '555-0142.');
  return memo.words.slice(first, last + 1);
};

const delayed = (words: Word[], seconds: number) =>
  words.map((w) => ({ ...w, start: w.start + seconds, end: w.end + seconds }));

it('does not join two partial takes across a long pause into one read', () => {
  const words = scriptTwo();
  const middle = Math.floor(words.length / 2);
  const halves = [...words.slice(0, middle), ...delayed(words.slice(middle), 10)];

  expect(cut(halves).map((r) => r.scriptId)).not.toContain(2);
});

it('keeps the full take over a later fragment of it', () => {
  const words = scriptTwo();
  const fragment = delayed(words.slice(0, Math.ceil(words.length * 0.55)), 600);
  const read = cut([...memo.words, ...fragment]).find((r) => r.scriptId === 2)!;

  expect(read).toMatchObject({ takes: 1, partial: 1 });
  expect(read.end).toBeLessThan(fragment[0].start);
});

it('keeps the full take over a later one that stops a few words short', () => {
  const first = memo.words.findIndex((w) => w.text === 'David');
  const last = memo.words.findIndex((w) => w.text === 'parts.');
  const stopped = delayed(memo.words.slice(first, last - 3), 600);
  const read = cut([...memo.words, ...stopped]).find((r) => r.scriptId === 1)!;

  expect(read).toMatchObject({ takes: 2, partial: 1 });
  expect(read.end).toBeLessThan(stopped[0].start);
});

const firstTake = (opening: string, ending: string) => {
  const first = memo.words.findIndex((w) => w.text === opening);
  const last = memo.words.findIndex((w) => w.text === ending);
  return memo.words.slice(first, last + 1);
};

it('keeps a complete take over a later one missing its last two words', () => {
  const restart = delayed(firstTake('David', 'parts.').slice(0, -2), 600);
  const read = cut([...memo.words, ...restart]).find((r) => r.scriptId === 1)!;

  expect(read.missingEdges).toBe(0);
  expect(read.end).toBeLessThan(restart[0].start);
});

it('judges a poorly heard full take without a longer one that stopped early', () => {
  const full = firstTake('Here', 'you.');
  // Two words in seven misheard, as in a noisy room: under what the clear restart reaches.
  const misheard = full.map((w, n) => (n % 7 === 1 || n % 7 === 4 ? { ...w, text: 'mm' } : w));
  const restart = delayed(full.slice(0, -10), 600);
  const others = memo.words.filter((w) => !full.includes(w));
  const words = [...others, ...misheard, ...restart].sort((a, b) => a.start - b.start);

  expect(cut(words).find((r) => r.scriptId === 4)).toMatchObject({ takes: 1, partial: 1 });
});
