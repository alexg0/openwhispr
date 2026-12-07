import { keepsSpokenWords } from '../keepsSpokenWords';

// The captain's choice on the Apple cleanup review: keep the transcript when Apple replaces words.
it.each([
  ['um so we should reviewen the deployment', 'So we should reviewen the deployment.'],
  ['Thursday no wait Friday at noon', 'Friday at noon.'],
  ['we meet at twenty past five', 'We meet at twenty past 5.'],
  ['Привет, как дела', 'Привет, как дела?'],
])('accepts a reply that only removes words or fixes punctuation: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(true);
});

it.each([
  ['wir sollten das reviewen', 'Wir sollten das überprüfen.'],
  ['Привет, как дела', 'Hello, how are you?'],
  ['das ist gut', 'That is good.'],
  ['go go go', 'Go, go, go, go.'],
])('rejects a reply with words that were not spoken: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(false);
});
