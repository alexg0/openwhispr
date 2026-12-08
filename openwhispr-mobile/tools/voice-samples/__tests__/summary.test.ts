/**
 * Intent: scores compare voice to text alone and with cleanup, so a run in which Apple's model never
 * answered is not a finished comparison.
 */
import { cleanupGaps, type ScoredRow } from '../summary';

const row = (memo: string | null, output: ScoredRow['output']) => ({ memo, output }) as ScoredRow;

it('names the inputs for which no cleanup reply came back', () => {
  const fallbacks = [row('quiet, headphones', 'app'), row(null, 'app')];

  expect(cleanupGaps(fallbacks)).toEqual(['any spoken read', 'any typed script']);
  expect(cleanupGaps([...fallbacks, row(null, 'model')])).toEqual(['any spoken read']);
  expect(
    cleanupGaps([...fallbacks, row(null, 'model'), row('quiet, headphones', 'model')]),
  ).toEqual([]);
});
