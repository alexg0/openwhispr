/**
 * Apple Intelligence cleans only a take in a language it runs in, and its reply must keep that
 * language and every script of the take. The captain's OPEN-2 trials: German, Arabic and mixed
 * takes came back translated into English; Russian, Ukrainian and Polish stayed.
 */
import {
  gateAppleCleanup,
  classifySampleResult,
  replyKeepsLanguage,
  scriptsIn,
  hasUnlistedScript,
} from '@/lib/appleLanguageCheck';
import { AppleLLM } from '@/lib/appleLLM';

jest.mock('@/lib/appleLLM', () => ({
  AppleLLM: { detectLanguageCodes: jest.fn(), supportsLocale: jest.fn() },
}));

const mockDetect = AppleLLM.detectLanguageCodes as jest.Mock;
const mockSupports = AppleLLM.supportsLocale as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe('before cleaning', () => {
  it('refuses a take whose language the model does not support', async () => {
    mockDetect.mockResolvedValue(['ar']);
    mockSupports.mockResolvedValue(false);

    expect(await gateAppleCleanup('مرحبا كيف حالك اليوم')).toEqual({
      ok: false,
      reason: 'unsupported_language',
      detail: 'ar',
    });
  });

  it('lets a supported take through with the languages heard', async () => {
    mockDetect.mockResolvedValue(['pl']);
    mockSupports.mockResolvedValue(true);

    expect(await gateAppleCleanup('dzień dobry spotkajmy się jutro')).toEqual({
      ok: true,
      languages: ['pl'],
    });
  });

  it('keeps the raw take when detection hears no language', async () => {
    mockDetect.mockResolvedValue([]);

    expect(await gateAppleCleanup('ok')).toEqual({
      ok: false,
      reason: 'unverified_language',
      detail: 'unknown',
    });
    expect(mockSupports).not.toHaveBeenCalled();
  });

  it('keeps the raw take when support for a heard language cannot be read', async () => {
    mockDetect.mockResolvedValue(['ru']);
    mockSupports.mockResolvedValue(undefined);

    expect(await gateAppleCleanup('привет как дела')).toEqual({
      ok: false,
      reason: 'unverified_language',
      detail: 'ru',
    });
  });
});

describe('after cleaning', () => {
  it('flags a German take answered in English', () => {
    expect(
      replyKeepsLanguage({
        raw: 'ähm wir treffen uns morgen um zehn',
        reply: 'We meet tomorrow at ten.',
        rawLanguages: ['de'],
        replyLanguages: ['en'],
      }),
    ).toEqual({ ok: false, reason: 'language_changed', detail: 'de' });
  });

  // The device names a clause of another language of the same script inside a sentence, so the
  // reply that translates it has lost that language even though the script is unchanged.
  it('flags an English and Spanish sentence whose Spanish clause came back in English', () => {
    expect(
      replyKeepsLanguage({
        raw: 'we should leave early because mañana por la tarde vamos a ir al cine con todos los amigos',
        reply: 'We should leave early because tomorrow afternoon we are all going to the movies.',
        rawLanguages: ['es', 'en'],
        replyLanguages: ['en'],
      }),
    ).toEqual({ ok: false, reason: 'language_changed', detail: 'es' });
  });

  it('flags a reply that introduces a language the take never had', () => {
    expect(
      replyKeepsLanguage({
        raw: 'we meet tomorrow at ten and then we go to lunch together',
        reply: 'We meet tomorrow at ten. Dann gehen wir zusammen essen.',
        rawLanguages: ['en'],
        replyLanguages: ['en', 'de'],
      }),
    ).toEqual({ ok: false, reason: 'language_changed', detail: 'de' });
  });

  // Intent (OPEN-72): the keyboard's Swift check and this one tell kana from Han the same way.
  it('flags Japanese that lost its kana, and does not leave a prolonged sound mark unchecked', () => {
    const raw = 'コーヒーを飲みながら明日の会議の資料を読みました';
    expect(
      replyKeepsLanguage({
        raw,
        reply: '喝咖啡 明日 会议 资料 读',
        rawLanguages: ['ja'],
        replyLanguages: ['ja'],
      }),
    ).toEqual({ ok: false, reason: 'script_missing', detail: 'Katakana' });
    expect(
      replyKeepsLanguage({
        raw,
        reply: 'コーヒーを飲みながら、明日の会議の資料を読みました。',
        rawLanguages: ['ja'],
        replyLanguages: ['ja'],
      }),
    ).toEqual({ ok: true });
  });

  // Intent (OPEN-72): halfwidth kana are Katakana to both checks; their voicing marks name no script.
  it('treats halfwidth kana as Katakana and leaves their voicing marks unchecked', () => {
    expect(scriptsIn('ｺﾝﾋﾟｭｰﾀｰ')).toEqual(new Set(['Katakana']));
    expect(hasUnlistedScript('ｶﾞｷﾞｸﾞ')).toBe(false);
    expect(
      replyKeepsLanguage({
        raw: 'ｺﾝﾋﾟｭｰﾀｰで会議の資料を読みました',
        reply: '计算机 会议 资料',
        rawLanguages: ['ja'],
        replyLanguages: ['ja'],
      }),
    ).toEqual({ ok: false, reason: 'script_missing', detail: 'Katakana' });
  });

  // Intent (OPEN-72): two languages in one script are more names than writing systems, so a
  // changed reply could have translated a passage the list never placed; short one-language takes
  // still pass.
  it('keeps a same-script mixed take raw when changed and cleans a short one-language take', () => {
    const raw =
      'we should check the server logs tomorrow morning y luego necesitamos revisar los registros del servidor';
    const both = { rawLanguages: ['en', 'es'], replyLanguages: ['en', 'es'] };
    expect(
      replyKeepsLanguage({
        raw,
        reply: 'We should check the server logs tomorrow morning, and then review the server logs.',
        ...both,
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'partial_languages' });
    expect(replyKeepsLanguage({ raw, reply: raw, ...both })).toEqual({ ok: true });
    expect(
      replyKeepsLanguage({
        raw: 'ok thanks',
        reply: 'OK, thanks.',
        rawLanguages: ['en'],
        replyLanguages: ['en'],
      }),
    ).toEqual({ ok: true });
  });

  // Intent (OPEN-72 finding 3): the detector names one language on both sides when it misses a
  // translated passage, so a changed reply that brings many words the take never held is not shown
  // to have kept the language, while ordinary cleanup of punctuation, case and fillers still passes.
  it('keeps the raw text when the detector misses a translated passage, and cleans ordinary edits', () => {
    const raw =
      'so um we reviewed the budget today and then i said we should meet again next week to finish the plan';
    const one = { rawLanguages: ['en'], replyLanguages: ['en'] };
    expect(
      replyKeepsLanguage({
        raw,
        reply:
          'We reviewed the budget today, and then dije que deberíamos reunirnos de nuevo la próxima semana para terminar el plan.',
        ...one,
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'lexical_drift' });
    expect(
      replyKeepsLanguage({
        raw,
        reply:
          'So, we reviewed the budget today, and then I said we should meet again next week to finish the plan.',
        ...one,
      }),
    ).toEqual({ ok: true });
    expect(
      replyKeepsLanguage({
        raw: '今日は会議があります。そして明日は資料を読みます',
        reply: '今日は会議があります。そして明日は資料を読みます。',
        rawLanguages: ['ja'],
        replyLanguages: ['ja'],
      }),
    ).toEqual({ ok: true });
    expect(
      replyKeepsLanguage({
        raw: '今日は会議があります。そして明日は資料を読みます',
        reply: '今日は会議があります。それから、来週には新しい企画書を作成します。',
        rawLanguages: ['ja'],
        replyLanguages: ['ja'],
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'lexical_drift' });
  });

  // Intent (OPEN-72): equal language lists that name fewer languages than the text has writing
  // systems are partial, so a changed reply is not shown to have kept its language.
  it('rejects changed text when equal language lists miss a writing system, and passes unchanged text', () => {
    const raw =
      'Мы встретились в понедельник и обсудили the quarterly budget with the finance team';
    const partial = { rawLanguages: ['ru'], replyLanguages: ['ru'] };
    expect(
      replyKeepsLanguage({
        raw,
        reply: 'Мы встретились в понедельник и обсудили квартальный бюджет с финансовой командой',
        ...partial,
      }),
    ).toEqual({ ok: false, reason: 'script_missing', detail: 'Latin' });
    expect(
      replyKeepsLanguage({
        raw,
        reply:
          'Мы встретились в понедельник, и обсудили the quarterly budget with the finance team.',
        ...partial,
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'partial_languages' });
    expect(replyKeepsLanguage({ raw, reply: raw, ...partial })).toEqual({ ok: true });
    expect(
      replyKeepsLanguage({
        raw,
        reply: `${raw}.`,
        rawLanguages: ['ru', 'en'],
        replyLanguages: ['ru', 'en'],
      }),
    ).toEqual({ ok: true });
  });

  it('flags a mixed Russian and English take that lost its Cyrillic', () => {
    expect(
      replyKeepsLanguage({
        raw: 'мы встретимся tomorrow at noon',
        reply: 'We will meet tomorrow at noon.',
        rawLanguages: [],
        replyLanguages: [],
      }),
    ).toEqual({ ok: false, reason: 'script_missing', detail: 'Cyrillic' });
  });

  it('keeps the raw take when detection is unsure and Spanish came back as English', () => {
    expect(
      replyKeepsLanguage({
        raw: 'nos vemos mañana a las diez en la oficina',
        reply: 'We will see each other tomorrow at ten in the office.',
        rawLanguages: [],
        replyLanguages: [],
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'unverified' });
  });

  it('accepts an unchanged take when detection is unsure', () => {
    expect(
      replyKeepsLanguage({
        raw: 'nos vemos mañana a las diez',
        reply: 'nos vemos mañana a las diez ',
        rawLanguages: [],
        replyLanguages: [],
      }),
    ).toEqual({ ok: true });
  });

  it('accepts a Ukrainian take cleaned in Ukrainian', () => {
    expect(
      replyKeepsLanguage({
        raw: 'ну ми зустрінемося завтра',
        reply: 'Ми зустрінемося завтра.',
        rawLanguages: ['uk'],
        replyLanguages: ['uk'],
      }),
    ).toEqual({ ok: true });
  });
});

describe('the language screen test', () => {
  const sample = 'dzień dobry';
  it.each([
    ['cleaned', { reply: 'Dzień dobry.', verdict: { ok: true as const } }],
    ['unchanged', { reply: 'dzień dobry', verdict: { ok: true as const } }],
    [
      'other_language',
      {
        reply: 'Good day.',
        verdict: { ok: false as const, reason: 'language_changed' as const, detail: 'pl' },
      },
    ],
    [
      'unverified_reply',
      {
        reply: 'Good day.',
        verdict: { ok: false as const, reason: 'unverified' as const, detail: 'unknown' },
      },
    ],
    [
      'script_missing',
      {
        reply: 'Good day.',
        verdict: { ok: false as const, reason: 'script_missing' as const, detail: 'Cyrillic' },
      },
    ],
    ['refused', { reply: undefined, verdict: undefined }],
  ])('reports %s', (outcome, input) => {
    expect(classifySampleResult({ sample, ...input })).toBe(outcome);
  });
});

describe('a take in a script nothing here can follow', () => {
  const raw = 'we should finish the quarterly report before Friday ᏣᎳᎩ ᎦᏬᏂᎯᏍᏗ';

  it('refuses a changed reply, since a translation would pass unseen', () => {
    expect(
      replyKeepsLanguage({
        raw,
        reply: 'We should finish the quarterly report before Friday. ᏣᎳᎩ ᎦᏬᏂᎯᏍᏗ',
        rawLanguages: ['en'],
        replyLanguages: ['en'],
      }),
    ).toEqual({ ok: false, reason: 'unverified', detail: 'unlisted_script' });
  });

  it('passes a reply that is the take unchanged', () => {
    expect(
      replyKeepsLanguage({ raw, reply: `${raw} `, rawLanguages: ['en'], replyLanguages: ['en'] }),
    ).toEqual({ ok: true });
  });
});

describe('a take in a script the device recognizes', () => {
  it.each([
    ['Telugu', 'ఇది ఒక పరీక్ష వాక్యం'],
    ['Gujarati', 'આ એક પરીક્ષણ વાક્ય છે'],
    ['Khmer', 'នេះគឺជាប្រយោគសាកល្បង'],
    ['Ethiopic', 'ይህ የሙከራ አረፍተ ነገር ነው'],
  ])('keeps the language of a %s take whose reply stays in it', (_script, raw) => {
    expect(
      replyKeepsLanguage({
        raw,
        reply: `${raw}.`,
        rawLanguages: ['xx'],
        replyLanguages: ['xx'],
      }),
    ).toEqual({ ok: true });
  });

  it('refuses a Telugu take translated into English', () => {
    expect(
      replyKeepsLanguage({
        raw: 'ఇది ఒక పరీక్ష వాక్యం',
        reply: 'This is a test sentence.',
        rawLanguages: ['te'],
        replyLanguages: ['en'],
      }),
    ).toEqual({ ok: false, reason: 'script_missing', detail: 'Telugu' });
  });
});
