import { mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

// The run writes recordings, transcripts and scores beside the memos, so the memos' folder must
// not be one that git could pick up.
// Both sides resolved, so a link counts as where it leads.
function isInside(path: string, folder: string): boolean {
  const from = relative(realpathSync.native(folder), realpathSync.native(path));
  return from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

export function assertOutsideCheckout(samples: string, checkout: string): void {
  if (isInside(samples, checkout)) {
    throw new Error(`${samples} is inside the checkout. Keep recordings and results outside it.`);
  }
}

// `results` can itself be a link, and an existing run folder could hold one.
export function createRunFolder(samples: string, checkout: string, name: string): string {
  const results = join(samples, 'results');
  mkdirSync(results, { recursive: true });
  if (!isInside(results, samples)) {
    throw new Error(`${results} leads outside ${samples}. Results stay in the samples folder.`);
  }
  assertOutsideCheckout(results, checkout);
  const run = join(results, name);
  mkdirSync(run);
  return run;
}
