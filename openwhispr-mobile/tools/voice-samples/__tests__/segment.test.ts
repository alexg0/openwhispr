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
