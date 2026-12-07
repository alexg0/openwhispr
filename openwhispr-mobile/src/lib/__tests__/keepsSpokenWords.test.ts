import { keepsSpokenWords } from '../keepsSpokenWords';

// Stock Apple cleanup keeps the transcript when the reply changes its wording.
it.each([
  ['so, um, we should reviewen the deployment', 'So we should reviewen the deployment.'],
  ['Thursday no wait Friday at noon', 'Friday at noon.'],
  ['I I think go go go', 'I think go.'],
  ['Привет, как дела', 'Привет, как дела?'],
  ['えーとはい明日行きます', 'はい、明日行きます。'],
  ['はい明日行きます', 'はい、明日行きます'],
  ['Set it to -1.5 uh today', 'Set it to -1.5 today.'],
  ['I think, um, so', 'I think so.'],
  ['Scale 1/2 today', 'Scale 1/2 today.'],
  ['Pay € 5 uh now', 'Pay €5 now.'],
  ['Meet at 3 no sorry 4', 'Meet at 4.'],
  ['Pay −$5, um, today', 'Pay −$5 today.'],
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
])('keeps the transcript when the reply changed or dropped content: %s', (original, cleaned) => {
  expect(keepsSpokenWords(original, cleaned)).toBe(false);
});
