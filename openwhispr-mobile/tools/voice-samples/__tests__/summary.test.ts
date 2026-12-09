/**
 * Intent: scores compare voice to text alone and with cleanup, so a run in which Apple's model never
 * answered is not a finished comparison.
 */
import { cleanupGaps, summarize, type ScoredRow } from '../summary';

const row = (memo: string | null, output: ScoredRow['output']) => ({ memo, output }) as ScoredRow;

it('names the inputs for which no cleanup reply came back', () => {
  const fallbacks = [row('quiet, headphones', 'app'), row(null, 'app')];

  expect(cleanupGaps(fallbacks)).toEqual(['any spoken read', 'any typed script']);
  expect(cleanupGaps([...fallbacks, row(null, 'model')])).toEqual(['any spoken read']);
  expect(
    cleanupGaps([...fallbacks, row(null, 'model'), row('quiet, headphones', 'model')]),
  ).toEqual([]);
});

// Bug: a run in which the app refused every input as too long could not say what size the model had
// reported, which is what the app's refusal depends on.
it('states the context size the model reported', () => {
  const summary = summarize([], [], [], { version: '1.8.0', package: '0.6.0' }, 8192);

  expect(summary).toContain('reported a context of 8192 tokens');
});
