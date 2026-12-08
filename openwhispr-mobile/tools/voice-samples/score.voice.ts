/**
 * Intent: score a transcript or a cleaned text against the committed scripts, where case,
 * punctuation and digits against number words do not count, and say which names, numbers and
 * negations were lost and which retracted words were left in.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import spec from './scripts.json';

const folder = mkdtempSync(join(tmpdir(), 'voice-score-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function score(script: number, stage: 'transcript' | 'cleaned', text: string) {
  const rows = join(folder, 'rows.jsonl');
  writeFileSync(rows, `${JSON.stringify({ script, stage, text })}\n`);
  return JSON.parse(
    execFileSync(
      'python3',
      [join(__dirname, 'score-wer.py'), rows, join(__dirname, 'scripts.json')],
      { encoding: 'utf8' },
    ),
  );
}

const typed = (id: number) => spec.scripts[id - 1].script;

it('accepts digits for the numbers a script spells out', () => {
  const written =
    'The meeting moved to 3:45 on Tuesday, March 9th. The total is $236.50. Call me at 555-0142.';

  expect(score(2, 'transcript', written)).toMatchObject({ edits: 0, words: 21, missing: [] });
  expect(score(2, 'cleaned', typed(2))).toMatchObject({ edits: 0, words: 21, missing: [] });
});

it('reads an amount said with "and" as the same amount', () => {
  const written = typed(2).replace('two hundred thirty six', 'two hundred and thirty-six');
  expect(written).not.toBe(typed(2));

  expect(score(2, 'transcript', written)).toMatchObject({ edits: 0, missing: [] });
  expect(score(2, 'cleaned', written)).toMatchObject({ edits: 0, missing: [] });
});

it('counts only the dropped unit words when an amount is written without them', () => {
  const written =
    'The meeting moved to 3.45 on Tuesday, March 9th. The total is 236.50. Call me at 555-0142.';

  expect(score(2, 'transcript', written)).toMatchObject({ edits: 2, missing: [] });
});

it('names the retracted words a cleanup left in', () => {
  expect(score(3, 'cleaned', typed(3)).retracted).toEqual([
    'um',
    'uh',
    'Thursday',
    'no wait',
    'I I',
  ]);
  expect(score(3, 'cleaned', spec.scripts[2].cleaned)).toMatchObject({ edits: 0, retracted: [] });
});

it('reports a lost "not"', () => {
  const written = "Can we meet on Friday at 10? I don't think the draft is ready. Do send it yet.";

  expect(score(3, 'cleaned', written)).toMatchObject({ edits: 1, missing: ['not send'] });
});

it('keeps neighboring numbers apart outside a clock time or phone number', () => {
  const written = typed(4).replace('twelfth, sorry, the nineteenth', '12th, 30, 19');

  expect(score(4, 'cleaned', written)).toMatchObject({ missing: [], retracted: ['um', '12'] });
});
