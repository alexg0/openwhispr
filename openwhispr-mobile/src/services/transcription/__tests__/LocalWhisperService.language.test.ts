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

describe('dictation languages and retake', () => {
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
});

describe('LocalWhisperService language handling', () => {
  const installFakeContext = (
    capture: { opts?: Record<string, unknown>; warmedPath?: string },
    downloaded: string[],
  ) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svc = LocalWhisperService as any;
    svc.whisperContext = {
      transcribe: (_uri: string, opts: Record<string, unknown>) => {
        capture.opts = opts;
        return { promise: Promise.resolve({ result: 'hi', segments: [], isAborted: false }) };
      },
    };
    svc.isAvailable = () => true;
    svc.getAvailableModels = async () =>
      ['base.en', 'base', 'tiny.en', 'tiny'].map((name) => ({
        name,
        downloaded: downloaded.includes(name),
        path: `/m/${name}.bin`,
      }));
    svc.ensureModelInitialized = async (modelPath: string) => {
      capture.warmedPath = modelPath;
    };
    svc.runExclusive = (fn: () => Promise<unknown>) => fn();
  };

  it('leaves language detection to Whisper when no hint is given', async () => {
    const capture: { opts?: Record<string, unknown> } = {};
    installFakeContext(capture, ['base']);
    await LocalWhisperService.transcribe('file://x.wav', { modelName: 'base' });
    expect(capture.opts).toMatchObject({ language: 'auto', translate: false });
  });

  it('keeps an explicit language', async () => {
    const capture: { opts?: Record<string, unknown> } = {};
    installFakeContext(capture, ['base']);
    await LocalWhisperService.transcribe('file://x.wav', { modelName: 'base', language: 'es' });
    expect(capture.opts).toMatchObject({ language: 'es' });
  });

  it('pins an English-only model to English when no hint is given', async () => {
    const capture: { opts?: Record<string, unknown> } = {};
    installFakeContext(capture, ['base.en']);
    await LocalWhisperService.transcribe('file://x.wav', { modelName: 'base.en' });
    expect(capture.opts).toMatchObject({ language: 'en' });
  });

  it('warms the multilingual model when there is no language hint', async () => {
    const capture: { warmedPath?: string } = {};
    installFakeContext(capture, ['base.en', 'base']);
    await LocalWhisperService.prepareForLanguage(undefined);
    expect(capture.warmedPath).toBe('/m/base.bin');
  });

  it('picks a multilingual model when there is no language hint, even if an English-only one is installed', async () => {
    installFakeContext({}, ['base.en', 'base', 'tiny.en', 'tiny']);
    await expect(LocalWhisperService.getRecommendedModelForLanguage(undefined)).resolves.toBe(
      'base',
    );
    await expect(LocalWhisperService.getRecommendedModelForLanguage('auto')).resolves.toBe('base');
    await expect(LocalWhisperService.getRecommendedModelForLanguage('en')).resolves.toBe('base.en');
    await expect(LocalWhisperService.getRecommendedModelForLanguage('es')).resolves.toBe('base');
  });
});
