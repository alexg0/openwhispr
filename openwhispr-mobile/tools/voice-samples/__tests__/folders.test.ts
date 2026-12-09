/** Intent: recordings and results are personal and never land where git could commit them. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertOutsideCheckout, createRunFolder } from '../folders';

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

it('writes a run only into a new folder inside the samples folder', () => {
  const linked = join(outside, 'linked');
  const elsewhere = join(outside, 'elsewhere');
  mkdirSync(linked);
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(linked, 'results'), 'junction');
  expect(() => createRunFolder(linked, checkout, 'run')).toThrow('leads outside');
  expect(readdirSync(elsewhere)).toEqual([]);

  createRunFolder(outside, checkout, 'run');
  expect(() => createRunFolder(outside, checkout, 'run')).toThrow('EEXIST');
});
