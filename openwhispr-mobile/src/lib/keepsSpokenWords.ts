const WORD = /[\p{L}\p{M}\p{N}]+/gu;

function words(text: string): string[] {
  return (text.normalize('NFC').toLowerCase().match(WORD) ?? []).filter(
    (w) => !/^\p{N}+$/u.test(w),
  );
}

// Stock on-device cleanup may only remove fillers, repeats and spoken corrections, and fix
// punctuation and case. A reply with a word the transcript never had (a translated term, a
// reworded passage) is rejected whole and the transcript is kept: this also rejects some valid
// rewrites such as "gonna" to "going to", which is accepted so that translation never gets through.
// Digit-only tokens are ignored since cleanup may write spoken numbers as digits.
export function keepsSpokenWords(original: string, cleaned: string): boolean {
  const available = new Map<string, number>();
  for (const word of words(original)) available.set(word, (available.get(word) ?? 0) + 1);
  for (const word of words(cleaned)) {
    const left = available.get(word) ?? 0;
    if (left === 0) return false;
    available.set(word, left - 1);
  }
  return true;
}
