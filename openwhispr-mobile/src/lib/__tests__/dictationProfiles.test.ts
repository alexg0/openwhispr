/**
 * The captain's cleanup-prompt writeup fixes the two default prompts byte for byte, and a take's
 * saved context may only carry a profile that is exactly a resolved one.
 */
import { createHash } from 'crypto';
import {
  DEFAULT_DICTATION_PROFILES,
  getActiveDictationProfile,
  listDictationProfiles,
  type DictationProfile,
  OFFLINE_CLEANUP_PROMPT,
  ONLINE_CLEANUP_PROMPT,
  renderCleanupPrompt,
  isOfflineProfile,
  resolveDictationProfile,
  sanitizeResolvedProfile,
  validateCustomJson,
} from '@/lib/dictationProfiles';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('default cleanup prompts', () => {
  it('match the writeup byte for byte', () => {
    expect(sha256(ONLINE_CLEANUP_PROMPT)).toBe(
      '2052a119402976fb7a14479061ff4c9adc9dedebbdb0fd5f3e340b993341acf3',
    );
    expect(sha256(OFFLINE_CLEANUP_PROMPT)).toBe(
      'debccf55c186987a91b01f955dfe153c115cad8ed2d33acfc4b1b88fd4c056d2',
    );
  });

  it('put the transcript where the online prompt names ${output}', () => {
    const rendered = renderCleanupPrompt(ONLINE_CLEANUP_PROMPT, 'um so we meet at noon');
    expect(rendered).toContain('um so we meet at noon');
    expect(rendered).not.toContain('${output}');
  });
});

describe('built-in profiles', () => {
  const byId = (id: string) => DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === id)!;

  it('pair each speech model with a text model as specified', () => {
    expect(byId('online').text).toEqual({
      kind: 'provider',
      providerId: 'openai',
      modelId: 'gpt-6-luna',
    });
    expect(byId('online').cleanup.reasoningEffort).toBe('none');
    expect(byId('offline').speech).toEqual({ kind: 'local', modelId: 'parakeet-v3' });
    expect(byId('offline').text).toEqual({ kind: 'apple' });
    expect(byId('hybrid').speech).toEqual({ kind: 'local', modelId: 'parakeet-v3' });
    expect(byId('hybrid').text).toEqual(byId('online').text);
    expect(byId('automatic').fallbackTo).toBe('offline');
  });

  it('resolves Automatic with the Offline stages as its fallback', () => {
    const resolved = resolveDictationProfile(byId('automatic'));
    expect(resolved.fallback?.profileId).toBe('offline');
    expect(resolved.fallback?.cleanup).toEqual({ mode: 'local', modelId: 'apple-fm' });
    expect(resolved.fallback?.localModel).toBe('parakeet-v3');
  });

  it('leaves Custom to the settings that exist today', () => {
    const resolved = resolveDictationProfile(byId('custom'));
    expect(resolved.dictation).toBeUndefined();
    expect(resolved.cleanup).toBeUndefined();
    expect(resolved.cleanupOptions.prompt).toBeUndefined();
  });
});

describe('custom JSON', () => {
  it.each(['model', 'messages', 'input', 'file', 'stream', 'system', 'Model'])(
    'refuses a body that sets %s',
    (key) => {
      expect(validateCustomJson(JSON.stringify({ [key]: 'x' })).ok).toBe(false);
    },
  );

  it('accepts other fields and never repeats the text it refuses', () => {
    expect(validateCustomJson('{"top_p":0.5}')).toEqual({ ok: true, value: { top_p: 0.5 } });
    const refused = validateCustomJson('{"secret-note": nope');
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).not.toContain('secret-note');
  });
});

describe('a profile read back from a take', () => {
  const automatic = resolveDictationProfile(
    DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'automatic')!,
    (id) => DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === id),
  );
  const manual = resolveDictationProfile(
    DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'hybrid')!,
  );

  it('survives a round trip through JSON', () => {
    const hybrid = resolveDictationProfile(
      DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'hybrid')!,
    );
    expect(sanitizeResolvedProfile(JSON.parse(JSON.stringify(hybrid)))).toEqual(hybrid);
  });

  it.each([
    ['a local model that does not exist', { ...manual, localModel: 'whisper-huge' }],
    ['a selection of the Cloud mode', { ...manual, dictation: { mode: 'openwhispr' } }],
    [
      'custom JSON that sets the model',
      {
        ...manual,
        cleanupOptions: { ...manual.cleanupOptions, customJson: '{"model":"x"}' },
      },
    ],
    [
      'an unknown reasoning effort',
      {
        ...manual,
        cleanupOptions: { ...manual.cleanupOptions, reasoningEffort: 'extreme' },
      },
    ],
    ['the withheld Automatic fallback', automatic],
  ])('is refused with %s', (_name, value) => {
    expect(sanitizeResolvedProfile(JSON.parse(JSON.stringify(value)))).toBeUndefined();
  });
});

describe('which profiles reach no server', () => {
  const resolved = (id: string) =>
    resolveDictationProfile(DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === id)!);

  it.each([
    ['offline', true],
    ['online', false],
    ['hybrid', false],
    ['automatic', false],
  ])('%s is network-free: %s', (id, expected) => {
    expect(isOfflineProfile(resolved(id))).toBe(expected);
  });
});

describe('Offline stays unable to reach a server after it is edited', () => {
  // A saved edit that points Offline at OpenAI, adds a fallback and a request body.
  const tampered: DictationProfile = {
    id: 'offline',
    name: 'Offline',
    builtIn: true,
    speech: { kind: 'provider', providerId: 'openai', modelId: 'gpt-transcribe' },
    speechOptions: { customJson: '{"temperature": 0}' },
    text: { kind: 'provider', providerId: 'openai', modelId: 'gpt-6-luna' },
    cleanup: { prompt: 'Fix ${output}', customJson: '{"top_p": 0.5}', reasoningEffort: 'low' },
    fallbackTo: 'offline',
  };

  it('lists and resolves it on-device whatever was saved', () => {
    const listed = listDictationProfiles({ activeId: 'offline', profiles: [tampered] }).find(
      (profile) => profile.id === 'offline',
    )!;
    const resolved = resolveDictationProfile(listed);
    expect(isOfflineProfile(resolved)).toBe(true);
    expect(resolved.dictation).toEqual({ mode: 'local', modelId: 'parakeet-v3' });
    expect(resolved.cleanup).toEqual({ mode: 'local', modelId: 'apple-fm' });
    expect(resolved.speechOptions).toBeUndefined();
    expect(resolved.cleanupOptions.customJson).toBeUndefined();
    expect(resolved.fallback).toBeUndefined();
    expect(resolved.cleanupOptions.prompt).toBe('Fix ${output}');
  });

  it('resolves the edited profile object itself on-device, not only through the list', () => {
    expect(isOfflineProfile(resolveDictationProfile(tampered))).toBe(true);
  });

  it('keeps an on-device model the user chose and lets cleanup be turned off', () => {
    const edited: DictationProfile = {
      ...tampered,
      speech: { kind: 'local', modelId: 'whisper-base' },
      text: { kind: 'none' },
    };
    const resolved = resolveDictationProfile(edited);
    expect(resolved.localModel).toBe('whisper-base');
    expect(resolved.cleanupEnabled).toBe(false);
    expect(isOfflineProfile(resolved)).toBe(true);
  });
});

describe('Automatic is withheld', () => {
  it('is not listed and a saved Automatic selection resolves to no profile', () => {
    const stored = { activeId: 'automatic', profiles: [] };
    expect(listDictationProfiles(stored).map((profile) => profile.id)).toEqual([
      'online',
      'offline',
      'hybrid',
      'custom',
    ]);
    expect(getActiveDictationProfile(stored)).toBeUndefined();
  });
});

describe('a saved profile that names a fallback', () => {
  it('is never listed or selectable, whatever its id', () => {
    const automatic = DEFAULT_DICTATION_PROFILES.find((profile) => profile.id === 'automatic')!;
    const renamed = { ...automatic, id: 'my-auto', name: 'My auto', builtIn: false };
    const stored = { activeId: 'my-auto', profiles: [renamed] };

    expect(listDictationProfiles(stored).some((profile) => profile.id === 'my-auto')).toBe(false);
    expect(getActiveDictationProfile(stored)).toBeUndefined();
  });
});
