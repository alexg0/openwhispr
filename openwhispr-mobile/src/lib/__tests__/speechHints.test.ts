/**
 * Goal: send each speech model what its API allows. gpt-transcribe takes a languages array
 * (preferred first), a prompt and a keywords array; the others take one language field only when
 * exactly one language is picked, else the languages named in the prompt.
 */
import { providerSpeechHints } from '@/lib/speechHints';
import { LANGUAGES } from '@/lib/languages';

const route = (providerId: string, modelId: string, endpoint = 'https://api.openai.com/v1') => ({
  providerId,
  modelId,
  endpoint,
});
const GPT_TRANSCRIBE = route('openai', 'gpt-transcribe');
const OTHERS = [
  route('openai', 'gpt-4o-transcribe'),
  route('openai', 'gpt-4o-mini-transcribe'),
  route('openai', 'whisper-1'),
  route('groq', 'whisper-large-v3-turbo', 'https://api.groq.com/openai/v1'),
  route('custom', 'my-model', 'https://speech.example.com/v1'),
];
const speechPrompt = 'Notes from a sailing trip.';
const tiers = [['Biscuit'], ['halyard']];

describe('gpt-transcribe', () => {
  it('sends languages and keywords as fields, with the prompt naming the preference', () => {
    expect(
      providerSpeechHints({ route: GPT_TRANSCRIBE, languages: ['ru', 'en'], speechPrompt, tiers }),
    ).toEqual({
      languages: ['ru', 'en'],
      prompt: `${speechPrompt}\nLanguages spoken: Russian (preferred), English.`,
      keywords: ['Biscuit', 'halyard'],
    });
  });

  it('drops keywords OpenAI would reject the request for', () => {
    const { keywords } = providerSpeechHints({
      route: GPT_TRANSCRIBE,
      languages: [],
      speechPrompt: '',
      tiers: [['a<b', 'c>d', 'two\nlines', 'carriage\rreturn', 'R&D, Inc.'], ['halyard']],
    });
    expect(keywords).toEqual(['R&D, Inc.', 'halyard']);
  });

  it('sends nothing when there is nothing to say', () => {
    expect(
      providerSpeechHints({ route: GPT_TRANSCRIBE, languages: [], speechPrompt: '', tiers: [[]] }),
    ).toEqual({});
  });

  // OpenAI rejects a multipart form of more than about 1,000 parts (desktop #2224).
  it('sends at most 900 keywords and puts the rest in the prompt after the written one', () => {
    const words = Array.from({ length: 1100 }, (_, i) => `w${i}`);
    const hints = providerSpeechHints({
      route: GPT_TRANSCRIBE,
      languages: ['ru', 'en'],
      speechPrompt,
      tiers: [words],
    });
    expect(hints.keywords).toEqual(words.slice(0, 900));
    expect(hints.prompt).toBe(
      `${speechPrompt}\nLanguages spoken: Russian (preferred), English.\n${words.slice(900).join(', ')}`,
    );
  });

  it('gives a long dictionary more than whisper-1’s 900 characters', () => {
    const words = Array.from({ length: 2000 }, (_, i) => `word${i}`);
    const { prompt } = providerSpeechHints({
      route: GPT_TRANSCRIBE,
      languages: [],
      speechPrompt: '',
      tiers: [words],
    });
    expect(prompt!.length).toBeGreaterThan(900);
    expect(prompt!.length).toBeLessThanOrEqual(8000);
  });
});

// Maltese is outside the languages the registry says Whisper takes.
describe('a language no decoder takes as a hint', () => {
  it('stays out of gpt-transcribe’s languages and is still named in the prompt', () => {
    const hints = providerSpeechHints({
      route: GPT_TRANSCRIBE,
      languages: ['mt', 'en'],
      speechPrompt: '',
      tiers: [[]],
    });
    expect(hints).toEqual({
      languages: ['en'],
      prompt: 'Languages spoken: Maltese (preferred), English.',
    });
  });

  // OpenAI and Groq serve Whisper's language set.
  it.each(OTHERS.filter((other) => other.providerId !== 'custom'))(
    'is named in the prompt, not forced, for $modelId',
    (other) => {
      expect(
        providerSpeechHints({ route: other, languages: ['mt'], speechPrompt: '', tiers: [[]] }),
      ).toEqual({ prompt: 'Language spoken: Maltese.' });
    },
  );

  // A Custom server got the picked code verbatim before this change; its engine is unknown.
  it('is still sent in the language field to a Custom server', () => {
    const custom = OTHERS.find((other) => other.providerId === 'custom')!;
    expect(
      providerSpeechHints({ route: custom, languages: ['mt'], speechPrompt: '', tiers: [[]] }),
    ).toEqual({ language: 'mt' });
  });
});

// Groq refuses a prompt over 896 characters, however it is made up.
it('lists every selectable language by code when their names would overrun Groq', () => {
  const every = [...new Set(LANGUAGES.map(({ code }) => code.split('-')[0]))].filter(
    (code) => code !== 'auto',
  );
  const written = 'x'.repeat(500);
  const { prompt } = providerSpeechHints({
    route: OTHERS[3],
    languages: every,
    speechPrompt: written,
    tiers: [['Biscuit'.repeat(200)]],
  });
  expect(prompt!.length).toBeLessThanOrEqual(896);
  expect(
    prompt!.startsWith(`${written}\nLanguages spoken, preferred first: ${every.join(', ')}.`),
  ).toBe(true);
});

describe.each(OTHERS)('$providerId $modelId', (other) => {
  it('sends the language field for exactly one language', () => {
    expect(providerSpeechHints({ route: other, languages: ['ru'], speechPrompt, tiers })).toEqual({
      language: 'ru',
      prompt: `${speechPrompt}\nhalyard, Biscuit`,
    });
  });

  it('names several languages in the prompt, written prompt first and dictionary last', () => {
    expect(
      providerSpeechHints({ route: other, languages: ['ru', 'en'], speechPrompt, tiers }),
    ).toEqual({
      prompt: `${speechPrompt}\nLanguages spoken: Russian (preferred), English.\nhalyard, Biscuit`,
    });
  });

  it('keeps a long dictionary within the model budget alongside the written prompt', () => {
    // Personal words, which only the budget bounds.
    const long = Array.from({ length: 2000 }, (_, i) => `word${i}`);
    const { prompt } = providerSpeechHints({
      route: other,
      languages: ['ru', 'en'],
      speechPrompt: 'x'.repeat(200),
      tiers: [long],
    });
    // The 4o models read it all; a Whisper decoder reads about 550 characters.
    const limit = other.modelId.startsWith('gpt-4o') ? 8000 : 550;
    expect(prompt!.length).toBeLessThanOrEqual(limit);
    expect(prompt!.startsWith('x'.repeat(200))).toBe(true);
    expect(prompt).toContain('word0, word1');
  });
});

// The captain's choice on review: protect the written prompt, trim lower-priority words.
it('keeps a full-length written prompt whole within what a Whisper decoder reads', () => {
  const { prompt } = providerSpeechHints({
    route: OTHERS[2],
    languages: ['ru'],
    speechPrompt: 'x'.repeat(500),
    tiers: [['Biscuit', 'y'.repeat(60), 'halyard']],
  });
  expect(prompt).toBe(`${'x'.repeat(500)}\nBiscuit`);
});

// A Chinese character costs about a token, so 220 of them already fill a Whisper window.
it('adds no dictionary words that would push a dense written prompt out of the decoder', () => {
  const written = '海'.repeat(220);
  const { prompt } = providerSpeechHints({
    route: OTHERS[2],
    languages: ['zh'],
    speechPrompt: written,
    tiers: [['Biscuit']],
  });
  expect(prompt).toBe(written);
});

// The written prompt and every language alone overrun the window: no word joins them.
it('adds no dictionary words when the written prompt and the languages fill the window', () => {
  const every = [...new Set(LANGUAGES.map(({ code }) => code.split('-')[0]))].filter(
    (code) => code !== 'auto',
  );
  const written = 'x'.repeat(500);
  const { prompt } = providerSpeechHints({
    route: OTHERS[2],
    languages: every,
    speechPrompt: written,
    tiers: [['Biscuit']],
  });
  expect(prompt).toBe(`${written}\nLanguages spoken, preferred first: ${every.join(', ')}.`);
});

// The same case on a hosted Whisper route, with the dense characters outside the BMP.
it('never splits a character when it cuts a dense first word', () => {
  const written = 'x'.repeat(500);
  const { prompt } = providerSpeechHints({
    route: OTHERS[2],
    languages: ['ru'],
    speechPrompt: written,
    tiers: [['𠀋'.repeat(40) + 'a'.repeat(600)]],
  });
  // 49 units are left and each of these characters costs 6.
  expect(prompt).toBe(`${written}\n${'𠀋'.repeat(8)}`);
});

// Only OpenAI's own route is known to read gpt-transcribe's long prompt: a Custom server under
// that model name keeps the Whisper budget, so the dictionary cannot crowd out the written prompt.
it('keeps a Custom server named gpt-transcribe to the Whisper budget', () => {
  const { prompt, languages, keywords } = providerSpeechHints({
    route: route('custom', 'gpt-transcribe', 'https://speech.example.com/v1'),
    languages: ['ru'],
    speechPrompt,
    tiers: [Array.from({ length: 2000 }, (_, i) => `word${i}`)],
  });
  expect(prompt!.startsWith(`${speechPrompt}\nword0, word1`)).toBe(true);
  expect(prompt!.length).toBeLessThanOrEqual(550);
  expect(languages).toBeUndefined();
  expect(keywords).toBeUndefined();
});
