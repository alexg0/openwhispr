import { keepsSpokenWords } from '../keepsSpokenWords';

// The captain's choice on the Apple cleanup review: keep the transcript when Apple replaces words.
it.each([
  ['um so we should reviewen the deployment', 'So we should reviewen the deployment.'],
  ['Thursday no wait Friday at noon', 'Friday at noon.'],
  ['Привет, как дела', 'Привет, как дела?'],
  ['えーとはい明日行きます', 'はい、明日行きます。'],
  ['はい明日行きます', 'はい、明日行きます'],
  ['Wir müssen das reviewen und Привет сказал он', 'Wir müssen das reviewen. Привет сказал он.'],
])('accepts a reply that only removes words or fixes punctuation: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(true);
});

it.each([
  ['wir sollten das reviewen', 'Wir sollten das überprüfen.'],
  ['Привет, как дела', 'Hello, how are you?'],
  ['das ist gut', 'That is good.'],
  ['go go go', 'Go, go, go, go.'],
  ['Alice pays Bob 100', 'Bob pays Alice 100.'],
  ['Alice pays Bob 100', 'Alice pays Bob 1000.'],
  ['we meet at twenty past five', 'We meet at 20 past 5.'],
  ['I said hello Привет, как дела', 'I said hello.'],
  ['はい明日行きます', 'はい、明日行きました。'],
])('rejects a reply that changed or dropped content: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(false);
});

describe('with a Simplified or Traditional choice', () => {
  const choice = { chineseScriptChoice: true };

  it('accepts the converted characters', () => {
    expect(keepsSpokenWords('嗯 会议 明天 开始', '會議明天開始。', choice)).toBe(true);
  });

  it('still holds the other words to the transcript', () => {
    expect(keepsSpokenWords('会议 starts tomorrow', '會議 begins tomorrow', choice)).toBe(false);
  });

  it('rejects converted characters without the choice', () => {
    expect(keepsSpokenWords('会议明天开始', '會議明天開始。')).toBe(false);
  });
});
