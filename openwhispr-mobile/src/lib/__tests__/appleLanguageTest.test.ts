/**
 * Default Apple cleanup types the recognizer's text (the captain's choice on the Apple cleanup card),
 * so the language screen's Test reports that instead of asking Apple's model.
 */
import { runAppleLanguageTest, SAMPLE_TAKES } from '@/lib/appleLanguageTest';
import { AppleLLM } from '../../../modules/apple-llm/src';

jest.mock('../../../modules/apple-llm/src', () => ({
  AppleLLM: { generateText: jest.fn(), detectLanguageCodes: jest.fn(), supportsLocale: jest.fn() },
}));

it('has a sample for Russian and Ukrainian', () => {
  expect(Object.keys(SAMPLE_TAKES)).toEqual(expect.arrayContaining(['ru', 'uk']));
});

it('reports a sample as typed raw without asking the model', async () => {
  expect(await runAppleLanguageTest('ru')).toEqual({ outcome: 'raw', sample: SAMPLE_TAKES.ru });
  expect(AppleLLM.generateText).not.toHaveBeenCalled();
});

it('reports no sample for a language without one', async () => {
  expect(await runAppleLanguageTest('xx')).toEqual({ outcome: 'no_sample' });
});
