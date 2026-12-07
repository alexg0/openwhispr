import { keepsSpokenWords } from '../keepsSpokenWords';

// Stock Apple cleanup keeps the transcript when the reply changes its wording.
it.each([
  ['so, uh, we should reviewen the deployment', 'So we should reviewen the deployment.'],
  ['Thursday no wait Friday at noon', 'Friday at noon.'],
  ['I I think the the plan', 'I think the plan.'],
  ['Try step 5. I I think so', 'Try step 5. I think so'],
  ['Passphrase: `hello`, uh, and then the end', 'Passphrase: `hello`, and then the end.'],
  ['Passphrase: ‘don’t uh stop’, uh fine', 'Passphrase: ‘don’t uh stop’, fine.'],
  ['passphrase: "Open Sesame" please', 'Passphrase: "Open Sesame", please.'],
  ['Delimiter: "|". Uh, check the example: "|".', 'Delimiter: "|". Check the example: "|".'],
  ['Привет, как дела', 'Привет, как дела?'],
  ['えーとはい明日行きます', 'はい、明日行きます。'],
  ['はい明日行きます', 'はい、明日行きます'],
  ['Set it to -1.5 uh today', 'Set it to -1.5 today.'],
  ['I think, uh, so', 'I think so.'],
  ['Scale 1/2 today', 'Scale 1/2 today.'],
  ['Pay € 5 uh now', 'Pay €5 now.'],
  ['Meet at 3 no sorry 4', 'Meet at 4.'],
  ['Pay −$5, uh, today', 'Pay −$5 today.'],
  ['Wir müssen das reviewen Привет сказал он', 'Wir müssen das reviewen. Привет сказал он.'],
])(
  'accepts a reply that only removes fillers, repeats and corrections: %s',
  (original, cleaned) => {
    expect(keepsSpokenWords(original, cleaned)).toBe(true);
  },
);

it.each([
  ['We have no evidence', 'We have evidence.'],
  ['I want a refund. No wait time, please', 'I want time, please.'],
  [
    'Set spacing to 10um on both sides. Um, that is enough',
    'Set spacing to 10 on both sides. That is enough.',
  ],
  ['Do not stop. Stop recording.', 'Do not stop recording.'],
  ['Enter 1 1 2', 'Enter 1 2'],
  ['Fly to Bora Bora', 'Fly to Bora'],
  ['Um, por favor', 'Por favor'],
  ['Eu pedi… um, não dois', 'Eu pedi… não dois'],
  ['Fly to bora bora', 'Fly to Bora'],
  ['It was very very cold', 'It was very cold'],
  ['Pay ₹500', 'Pay 500'],
  ['O código é um um dois', 'O código é um dois'],
  ['Pay US$500', 'Pay US 500'],
  ['Pay US 500', 'Pay US$500'],
  ['Balance US−$500', 'Balance US$500'],
  ['Balance US$500', 'Balance US−$500'],
  ['Enter A A B', 'Enter A B'],
  ['Code B A A', 'Code B A'],
  ['Code A A 7', 'Code A 7'],
  ['Code A A', 'Code A'],
  ['Code I I', 'Code I'],
  ['Use code I I for entry', 'Use code I for entry'],
  ['I I 5 times', 'I 5 times'],
  ['The code is I I. Think so', 'The code is I. Think so'],
  ['I I. Think so', 'I. Think so'],
  ['Code I I 5', 'Code I 5'],
  ['Say a a plan 5', 'Say a plan 5'],
  ['السعر ١٬٢٥٠', 'السعر ١٫٢٥٠'],
  ['Pay 5 $', 'Pay 5'],
  ['Meet Tuesday. No wait Friday', 'Meet Friday'],
  ['I want absolutely no wait time', 'I want time.'],
  ['Set spacing to 10 mm', 'Set spacing to 10.'],
  ['Eu pedi um, não dois', 'Eu pedi, não dois.'],
  ['Scale 1 / 2', 'Scale 1, 2.'],
  ['Remise 20 %', 'Remise 20.'],
  ['Set spacing to 10um, then stop', 'Set spacing to 10, then stop.'],
  ['Scale 1/2', 'Scale 1–2.'],
  ['Pay € 5', 'Pay 5.'],
  ['Pay −$5', 'Pay $5.'],
  ['I said absolutely no thanks', 'I said thanks.'],
  ['Um café, por favor', 'Café, por favor.'],
  ['Um, ok. Um café', 'Ok. Café.'],
  ['Pay −$5', 'Pay $5.'],
  ['الخصم ٢٠٪', 'الخصم ٢٠'],
  ['Er kommt morgen', 'Kommt morgen.'],
  ['Eu quero um café', 'Eu quero café.'],
  ['Discount 20%', 'Discount 20.'],
  ['Set 1e−3', 'Set 1e3.'],
  ['Pay $5', 'Pay 5.'],
  ['I said no thanks today', 'I said thanks today.'],
  ['wir sollten das reviewen', 'Wir sollten das überprüfen.'],
  ['Привет, как дела', 'Hello, how are you?'],
  ['Alice pays Bob 100', 'Bob pays Alice 100.'],
  ['Alice pays Bob 100', 'Alice pays Bob 1000.'],
  ['Set it to −1.5', 'Set it to 1.'],
  ['Set it to -1.5', 'Set it to 1.5.'],
  ['we meet at twenty past five', 'We meet at 20 past 5.'],
  ['I said hello Привет, как дела', 'I said hello.'],
  ['はい明日行きます', 'はい、明日行きました。'],
  ['食べなかった', '食べた。'],
  ["I'll send it mañana por la tarde", "I'll send it."],
  ['会议明天开始', '假期今天取消。'],
  ['会议明天开始', '會議明天開始。'],
  ['Use code: I I for entry', 'Use code: I for entry'],
  ['Use code: I I think so', 'Use code: I think so'],
  ['I I is the code', 'I is the code'],
  ['Passphrase: ‘I I think so’', 'Passphrase: ‘I think so’'],
  ['Passphrase: "I I think so"', 'Passphrase: "I think so"'],
  ['Passphrase: `I I think so`', 'Passphrase: `I think so`'],
  ['Passphrase: `uh hello`', 'Passphrase: `hello`'],
  ['Passphrase: "hello uh world"', 'Passphrase: "hello world"'],
  ['Passphrase: «the the cat»', 'Passphrase: «the cat»'],
  ['Passphrase: "Open Sesame"', 'Passphrase: "open sesame"'],
  ['Delimiter: "|". Example: "|".', 'Delimiter: ";". Example: "|".'],
  ['Delimiter: "|". Uh, check the example — "|".', 'Delimiter. Check the example: "|".'],
  [
    'The passphrase is: "Open Sesame". Hint — "Open Sesame".',
    'The passphrase is "open sesame". Hint: "Open Sesame".',
  ],
  [
    'Passphrase: "Open Sesame" and hint: "Open Sesame Street"',
    'Passphrase: "open sesame", and hint: "Open Sesame Street".',
  ],
  ['Passphrase: ‘don’t uh stop’', 'Passphrase: ‘don’t stop’'],
  ['Passphrase: ‘don’t uh stop’, uh fine', 'Passphrase: ‘don’t stop’, fine.'],
])('keeps the transcript when the reply changed or dropped content: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(false);
});

// With the saved Chinese character choice named in the prompt, a reply may convert characters one
// for one toward that script, but only to unambiguous listed variants.
it.each([
  ['会议明天开始', '會議明天開始。', 'zh-TW'],
  ['會議明天開始', '会议明天开始。', 'zh-CN'],
  ['会议明天开始', '会议明天开始。', 'zh-TW'],
  ['嗯,会议明天开始', '會議明天開始。', 'zh-TW'],
] as const)(
  'accepts a verified Chinese script conversion: %s',
  (original, cleaned, chineseScript) => {
    expect(keepsSpokenWords(original, cleaned, { chineseScript })).toBe(true);
  },
);

it.each([
  ['会议明天开始', '假期今天取消。', 'zh-TW'],
  ['会议明天开始', '會議明天開始。', undefined],
  ['会议明天开始', '會議明天開始。', 'zh-CN'],
  ['會議明天開始', '会议明天开始。', 'zh-TW'],
  ['會議明天開始', '會議明天開', 'zh-TW'],
  ['开始理发', '開始理發', 'zh-TW'],
  ['皇后来了', '皇後來了', 'zh-TW'],
  ['哪吒来了', '哪咤来了', 'zh-TW'],
  ['宁中则', '寧中則', 'zh-TW'],
  ['宁中则', '寧中則', 'zh-CN'],
  ['哪咤来了', '哪吒来了', 'zh-CN'],
] as const)(
  'keeps the transcript for a Chinese reply that is not a verified conversion: %s',
  (original, cleaned, chineseScript) => {
    expect(keepsSpokenWords(original, cleaned, { chineseScript })).toBe(false);
  },
);
