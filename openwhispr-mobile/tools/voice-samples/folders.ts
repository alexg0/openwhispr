import { mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

// The run writes recordings, transcripts and scores beside the memos, so the memos' folder must
// not be one that git could pick up.
export function assertOutsideCheckout(samples: string, checkout: string): void {
  const path = relative(realpathSync.native(checkout), realpathSync.native(samples));
  if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    throw new Error(`${samples} is inside the checkout. Keep recordings and results outside it.`);
  }
}

// `results` can itself be a link, and an existing run folder could hold one.
export function createRunFolder(samples: string, checkout: string, name: string): string {
  const results = join(samples, 'results');
  mkdirSync(results, { recursive: true });
  assertOutsideCheckout(results, checkout);
  const run = join(results, name);
  mkdirSync(run);
  return run;
}
