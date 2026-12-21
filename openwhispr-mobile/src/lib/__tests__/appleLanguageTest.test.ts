/**
 * The language screen's Test must judge a sample the way production cleanup does, for every
 * language the screen offers it for: an unconfirmed language is never reported as cleaned.
 */
import { runAppleLanguageTest, SAMPLE_TAKES } from '@/lib/appleLanguageTest';
import { AppleLLM } from '../../../modules/apple-llm/src';

jest.mock('../../../modules/apple-llm/src', () => ({
  AppleLLM: {
    generateText: jest.fn(),
    detectLanguageCodes: jest.fn(),
    supportsLocale: jest.fn(),
  },
}));
jest.mock('@/lib/appleLLM', () => ({
  AppleLLM: jest.requireMock('../../../modules/apple-llm/src').AppleLLM,
}));

const mock = AppleLLM as unknown as Record<
  'generateText' | 'detectLanguageCodes' | 'supportsLocale',
  jest.Mock
>;

beforeEach(() => jest.clearAllMocks());

it('has a sample for Russian and Ukrainian', () => {
  expect(Object.keys(SAMPLE_TAKES)).toEqual(expect.arrayContaining(['ru', 'uk']));
});

it('does not clean when the language cannot be confirmed', async () => {
  mock.detectLanguageCodes.mockResolvedValue([]);

  expect(await runAppleLanguageTest('ru')).toEqual({
    outcome: 'not_cleaned',
    sample: SAMPLE_TAKES.ru,
  });
  expect(mock.generateText).not.toHaveBeenCalled();
});

it('reports a Russian sample cleaned in Russian', async () => {
  mock.detectLanguageCodes.mockResolvedValue(['ru']);
  mock.supportsLocale.mockResolvedValue(true);
  mock.generateText.mockResolvedValue({
    text: 'Я думаю, нам стоит перенести встречу на четверг после обеда, если всех это устраивает.',
  });

  expect((await runAppleLanguageTest('ru')).outcome).toBe('cleaned');
});

it('reports a Russian sample answered in English as another language', async () => {
  mock.detectLanguageCodes.mockResolvedValueOnce(['ru']).mockResolvedValueOnce(['en']);
  mock.supportsLocale.mockResolvedValue(true);
  mock.generateText.mockResolvedValue({ text: 'I think we should move the meeting to Thursday.' });

  expect((await runAppleLanguageTest('ru')).outcome).toBe('other_language');
});
