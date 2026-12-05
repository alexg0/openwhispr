import { DEFAULT_CLEANUP_PROMPT } from '@/config/prompts/registry';
import languageRegistry from '@/config/languageRegistry.json';
import { TONE_INSTRUCTIONS, TONE_PRIORITY_INSTRUCTION } from '@/services/agent/composerPrompt';
import { sharedDictionaryHint } from '@/lib/sharedDictionaryHints';
import type { ReasoningRequest } from '@/types';

export interface ProviderPrompt {
  systemPrompt: string;
  text: string;
}

// Wording mirrors the server's getSystemPrompt (openwhispr-api lib/prompts.ts),
// so a provider receives the same instructions OpenWhispr Cloud would send;
// the tone sentences are the server's, shared with the keyboard composer.
const DICTIONARY_PREFIX =
  'Custom Dictionary (use these exact spellings when they appear in the text): ';

// Reasoning models wrap their thinking in <think> blocks. A reply cut off by the
// token limit leaves the last block unclosed, so it runs to the end of the text.
export function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();
}

function languageInstruction(language: string | undefined): string | undefined {
  if (!language || language === 'en') return undefined;
  const entry: { code: string; instruction?: string } | undefined = languageRegistry.languages.find(
    (candidate) => candidate.code === language,
  );
  return entry?.instruction ?? languageRegistry._genericTemplate.replace('{{code}}', language);
}

// Apple's model translates some speech (German, the second language of mixed speech) into English
// despite the cleanup prompt, and general "never translate" wording doesn't stop it; naming the
// language does. These lines are for it alone, so the shared cleanup prompt stays as the server's.
function onDeviceLanguageInstruction(
  spoken: string[],
  preferred: string | undefined,
): string | undefined {
  if (spoken.length > 1) {
    return `LANGUAGE: The transcript mixes ${spoken.join(' and ')}. You MUST keep every word in the language it was spoken in and never translate. If you cannot clean it, output the transcript unchanged.`;
  }
  const [name] = spoken;
  const setting = preferred
    ? languageRegistry.languages.find((candidate) => candidate.code === preferred)
    : undefined;
  if (name) {
    // The language setting's instruction also picks a script (zh-TW), so it stands when it agrees
    // with what was said, and never turns other speech into the set language.
    // A name can carry a script or region: "Chinese, Simplified", "Chinese (Traditional)".
    const base = (value: string): string => value.split(/[ ,(]/)[0];
    if (setting && base(setting.label) === base(name)) return languageInstruction(preferred);
    return `LANGUAGE: The transcript is in ${name}. You MUST respond in ${name} and never translate. If you cannot clean it, output the transcript unchanged.`;
  }
  return (
    languageInstruction(preferred) ??
    'LANGUAGE: Reply in the same language and script as the transcript. Never translate it. If you cannot clean text in that language, output the transcript unchanged.'
  );
}

export function buildProviderPrompt(request: ReasoningRequest): ProviderPrompt {
  if (request.systemPrompt) return { systemPrompt: request.systemPrompt, text: request.text };
  const agentName = request.agentName?.trim() ?? '';
  const customPrompt = request.customPrompt?.trim() ? request.customPrompt : undefined;
  const template = customPrompt ?? DEFAULT_CLEANUP_PROMPT;
  const parts = [template.replace(/\{\{agentName\}\}/g, (): string => agentName)];
  // A custom prompt may itself ask for another language, so it is left as the user wrote it.
  const language =
    request.spokenLanguages && !customPrompt
      ? onDeviceLanguageInstruction(request.spokenLanguages, request.language)
      : languageInstruction(request.language);
  if (language) parts.push(language);
  const words = request.customDictionary?.map((word) => word.trim()).filter(Boolean) ?? [];
  if (words.length) parts.push(DICTIONARY_PREFIX + words.join(', '));
  const shared = request.sharedDictionary?.map((word) => word.trim()).filter(Boolean) ?? [];
  if (shared.length) parts.push(sharedDictionaryHint(shared));
  // A custom cleanup prompt is the user's own instruction, which the tone's
  // priority sentence would override; the server skips the tone the same way.
  const tone = !customPrompt && request.tone ? TONE_INSTRUCTIONS[request.tone] : undefined;
  if (tone) parts.push(`${tone} ${TONE_PRIORITY_INSTRUCTION}`);
  return {
    systemPrompt: parts.join('\n\n'),
    text: `<transcript>\n${request.text}\n</transcript>\n\nOutput only the cleaned transcript.`,
  };
}
