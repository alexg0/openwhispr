/**
 * Goal: Whisper on the phone auto-detects for auto or several languages (never the old 'en'
 * default, upstream PR #2885), and redoes a take it heard in a language nobody picked.
 */
import { LocalWhisperService } from '../LocalWhisperService';

const mockHeard: string[] = [];
const mockTranscribe = jest.fn((_uri: string, options: { language: string }) => ({
  promise: Promise.resolve({
    result: `decoded as ${options.language}`,
    // whisper.cpp reports the detected code under 'auto', else the one it was told.
    language: options.language === 'auto' ? mockHeard[0] : options.language,
    segments: [],
    isAborted: false,
  }),
}));

jest.mock('whisper.rn', () => ({
  initWhisper: jest.fn(async () => ({ transcribe: mockTranscribe, release: jest.fn() })),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1 })),
  readDirectoryAsync: jest.fn(async () => ['base.bin', 'base.en.bin']),
}));
jest.mock('../keyboardEngineRefresh', () => ({ refreshKeyboardEngine: jest.fn() }));

const decodedLanguages = (): string[] =>
  mockTranscribe.mock.calls.map(([, options]) => options.language);

beforeEach(() => {
  jest.clearAllMocks();
  mockHeard.length = 0;
});

it('auto-detects when no language is given', async () => {
  mockHeard.push('ru');
  await LocalWhisperService.transcribe('file://a.wav', { modelName: 'base' });
  expect(decodedLanguages()).toEqual(['auto']);
});

it('keeps a take heard in a picked language', async () => {
  mockHeard.push('en');
  const response = await LocalWhisperService.transcribe('file://a.wav', {
    pickedLanguages: ['ru', 'en'],
  });
  expect(decodedLanguages()).toEqual(['auto']);
  expect(response.text).toBe('decoded as auto');
});

it('redoes a take heard in an unpicked language in the preferred one', async () => {
  mockHeard.push('uk');
  const response = await LocalWhisperService.transcribe('file://a.wav', {
    pickedLanguages: ['ru', 'en'],
  });
  expect(decodedLanguages()).toEqual(['auto', 'ru']);
  expect(response.text).toBe('decoded as ru');
});

// Goal: the written prompt is Whisper's initial prompt, on the retake too.
it('gives the native decoder the initial prompt on both passes', async () => {
  mockHeard.push('uk');
  await LocalWhisperService.transcribe('file://a.wav', {
    pickedLanguages: ['ru', 'en'],
    prompt: 'Notes from a sailing trip.',
  });
  expect(mockTranscribe.mock.calls.map(([, options]) => options)).toEqual([
    expect.objectContaining({ language: 'auto', prompt: 'Notes from a sailing trip.' }),
    expect.objectContaining({ language: 'ru', prompt: 'Notes from a sailing trip.' }),
  ]);
});

it('keeps English for the old positional call', async () => {
  await LocalWhisperService.transcribe('file://a.wav', 'base');
  expect(decodedLanguages()).toEqual(['en']);
});

it('prepares the multilingual model unless English is asked for', async () => {
  await expect(LocalWhisperService.getRecommendedModelForLanguage()).resolves.toBe('base');
  await expect(LocalWhisperService.getRecommendedModelForLanguage('auto')).resolves.toBe('base');
  await expect(LocalWhisperService.getRecommendedModelForLanguage('en')).resolves.toBe('base.en');
});

// The registry lists Maltese as outside Whisper's languages.
it('leaves a language Whisper lacks to auto-detect, with no retake in it', async () => {
  mockHeard.push('uk');
  await LocalWhisperService.transcribe('file://a.wav', { language: 'mt' });
  await LocalWhisperService.transcribe('file://a.wav', { pickedLanguages: ['mt', 'en'] });
  expect(decodedLanguages()).toEqual(['auto', 'auto']);
});
