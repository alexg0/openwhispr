/**
 * Goal: send each speech model what its API allows. gpt-transcribe takes a languages array
 * (preferred first), a prompt and a keywords array; the others take one language field only when
 * exactly one language is picked, else the languages named in the prompt.
 */
import { providerSpeechHints } from '@/lib/speechHints';
import { dictionaryPromptLimit } from '@/lib/transcriptionPromptCap';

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

  it('has its own prompt budget, not whisper-1’s 900 characters', () => {
    expect(dictionaryPromptLimit(GPT_TRANSCRIBE)).toBeGreaterThan(900);
  });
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
    // Personal words, which only the model's budget bounds.
    const long = Array.from({ length: 2000 }, (_, i) => `word${i}`);
    const { prompt } = providerSpeechHints({
      route: other,
      languages: ['ru', 'en'],
      speechPrompt: 'x'.repeat(500),
      tiers: [long],
    });
    expect(prompt!.length).toBeLessThanOrEqual(dictionaryPromptLimit(other));
    expect(prompt!.startsWith('x'.repeat(500))).toBe(true);
    expect(prompt).toContain('word0, word1');
  });
});
