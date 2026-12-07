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
// Detection can miss a second language or an English term, so every line also keeps words in
// unnamed languages (hedging with "possibly other languages" made the model translate). The language
// setting is never an output language here, or it would translate speech in another one; it only
// picks the characters for speech already heard as Chinese, which detection reads from the transcript.
// A bare "copy every word" fought the cleanup prompt (a spoken correction was undone), so the edits
// allowed are named. The last sentence is what keeps English terms inside other speech more often.
const KEEP_OR_UNCHANGED = [
  'You MUST keep every word in the language it was spoken in and never translate, including English words inside other speech.',
  'Clean up only by removing fillers and repeats and fixing punctuation; never swap a word for another.',
  'When the speaker corrects themself, keep the correction.',
  'If cleaning would translate a word or change the meaning, or you cannot clean it, output the transcript unchanged.',
  'Technical terms and anglicisms are part of the speech: copy them letter for letter.',
].join(' ');

// The saved Chinese character choice, when detection heard only Chinese: the one place the prompt
// names a script, and the target the reply check accepts conversions toward.
export function corroboratedChineseScript(
  spoken: string[] | undefined,
  preferred: string | undefined,
): 'zh-CN' | 'zh-TW' | undefined {
  if (spoken?.length !== 1 || !spoken[0].startsWith('Chinese')) return undefined;
  return preferred === 'zh-TW' || preferred === 'zh-CN' ? preferred : undefined;
}

function onDeviceLanguageInstruction(
  spoken: string[],
  preferred: string | undefined,
): { instruction: string; closing: string | undefined } {
  let [name] = spoken;
  // Only naming the script moved the model; an added "write in Traditional characters" line didn't.
  const script = corroboratedChineseScript(spoken, preferred);
  if (script) name = `Chinese, ${script === 'zh-TW' ? 'Traditional' : 'Simplified'}`;
  let line = 'Reply in the same languages and scripts as the transcript.';
  if (spoken.length > 1) line = `The transcript mixes ${spoken.join(' and ')}.`;
  // The English dictionary hints that follow turned German replies into English; saying the
  // language again after them stopped it, where moving the whole instruction there did not.
  let closing: string | undefined;
  // English goes without: a repeat after the hints and a casual tone once cost a spoken correction.
  // Detection can miss other speech, so an English-only result does not promise it is kept.
  if (spoken.length === 1) {
    line = `You MUST respond in ${name}, exactly as spoken.`;
    if (name !== 'English') closing = line;
  }
  // As the instruction's last sentence it cut how often a second language was translated. It does
  // not prevent that, and dictionary hints can still follow it.
  const copyAll = spoken.length > 1 ? ' Words in any language MUST be copied unchanged.' : '';
  return { instruction: `LANGUAGE: ${line} ${KEEP_OR_UNCHANGED}${copyAll}`, closing };
}

export function buildProviderPrompt(request: ReasoningRequest): ProviderPrompt {
  if (request.systemPrompt) return { systemPrompt: request.systemPrompt, text: request.text };
  const agentName = request.agentName?.trim() ?? '';
  const customPrompt = request.customPrompt?.trim() ? request.customPrompt : undefined;
  const template = customPrompt ?? DEFAULT_CLEANUP_PROMPT;
  const parts = [template.replace(/\{\{agentName\}\}/g, (): string => agentName)];
  // A custom prompt keeps the saved language instruction it always had, on every route.
  let language: string | undefined;
  let closing: string | undefined;
  if (!request.spokenLanguages || customPrompt) language = languageInstruction(request.language);
  else {
    ({ instruction: language, closing } = onDeviceLanguageInstruction(
      request.spokenLanguages,
      request.language,
    ));
  }
  if (language) parts.push(language);
  const beforeHints = parts.length;
  const words = request.customDictionary?.map((word) => word.trim()).filter(Boolean) ?? [];
  if (words.length) parts.push(DICTIONARY_PREFIX + words.join(', '));
  const shared = request.sharedDictionary?.map((word) => word.trim()).filter(Boolean) ?? [];
  if (shared.length) parts.push(sharedDictionaryHint(shared));
  // A custom cleanup prompt is the user's own instruction, which the tone's
  // priority sentence would override; the server skips the tone the same way.
  const tone = !customPrompt && request.tone ? TONE_INSTRUCTIONS[request.tone] : undefined;
  if (tone) parts.push(`${tone} ${TONE_PRIORITY_INSTRUCTION}`);
  if (closing && parts.length > beforeHints) parts.push(closing);
  return {
    systemPrompt: parts.join('\n\n'),
    text: `<transcript>\n${request.text}\n</transcript>\n\nOutput only the cleaned transcript.`,
  };
}
