/** Intent: recordings and results are personal and never land where git could commit them. */
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertOutsideCheckout } from '../folders';

const checkout = join(__dirname, '../../../..');
const outside = mkdtempSync(join(tmpdir(), 'voice-folders-'));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

it('refuses a samples folder inside the checkout, however it is reached', () => {
  const link = join(outside, 'link');
  symlinkSync(__dirname, link, 'junction');

  for (const samples of [checkout, __dirname, link]) {
    expect(() => assertOutsideCheckout(samples, checkout)).toThrow('inside the checkout');
  }
  expect(() => assertOutsideCheckout(outside, checkout)).not.toThrow();
});
