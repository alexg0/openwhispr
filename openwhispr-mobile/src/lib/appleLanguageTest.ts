import { AppleLLM } from '../../modules/apple-llm/src';
import { OFFLINE_CLEANUP_PROMPT, renderCleanupPrompt } from '@/lib/dictationProfiles';
import {
  baseLanguage,
  classifySampleResult,
  gateAppleCleanup,
  verifyAppleReply,
  type SampleOutcome,
} from '@/lib/appleLanguageCheck';

// Unpunctuated, lower-case speech with a filler, the shape cleanup is meant to fix.
export const SAMPLE_TAKES: Record<string, string> = {
  en: 'um so i think we should move the meeting to thursday afternoon if that works for everyone',
  es: 'eh entonces creo que deberíamos mover la reunión al jueves por la tarde si les parece bien',
  fr: 'euh donc je pense qu on devrait déplacer la réunion à jeudi après-midi si ça convient à tout le monde',
  de: 'äh also ich denke wir sollten das meeting auf donnerstagnachmittag verschieben wenn das für alle passt',
  it: 'ehm quindi penso che dovremmo spostare la riunione a giovedì pomeriggio se va bene a tutti',
  pt: 'hum então acho que devíamos mudar a reunião para quinta à tarde se estiver bom para todos',
  ja: 'えーと それで 会議を木曜日の午後に移したほうがいいと思います みなさんが大丈夫なら',
  zh: '呃 所以我觉得我们应该把会议改到星期四下午 如果大家都方便的话',
  ko: '음 그래서 회의를 목요일 오후로 옮기는 게 좋을 것 같아요 다들 괜찮으시면',
  ru: 'ну в общем я думаю нам стоит перенести встречу на четверг после обеда если всех это устраивает',
  uk: 'ну в загальному я думаю нам варто перенести зустріч на четвер після обіду якщо всіх це влаштовує',
  pl: 'no więc myślę że powinniśmy przenieść spotkanie na czwartek po południu jeśli wszystkim to pasuje',
  nl: 'eh dus ik denk dat we de vergadering naar donderdagmiddag moeten verplaatsen als dat iedereen past',
  tr: 'şey yani bence toplantıyı perşembe öğleden sonraya almalıyız herkese uygunsa',
  ar: 'يعني أعتقد أنه يجب علينا نقل الاجتماع إلى بعد ظهر الخميس إذا كان ذلك مناسبا للجميع',
};

export type LanguageTestResult =
  | { outcome: SampleOutcome; sample: string; reply?: string }
  | { outcome: 'unsupported_language' | 'unverified_language'; sample: string; language?: string }
  | { outcome: 'no_sample' };

export async function runAppleLanguageTest(code: string): Promise<LanguageTestResult> {
  const sample = SAMPLE_TAKES[baseLanguage(code)];
  if (!sample) return { outcome: 'no_sample' };
  try {
    const gate = await gateAppleCleanup(sample);
    if (!gate.ok) {
      return gate.reason === 'unsupported_language'
        ? { outcome: 'unsupported_language', sample, language: gate.detail }
        : { outcome: 'unverified_language', sample };
    }
    const result = await AppleLLM.generateText({
      instructions: '',
      prompt: renderCleanupPrompt(OFFLINE_CLEANUP_PROMPT, sample),
    });
    const reply = result.text.trim();
    const verdict = await verifyAppleReply(sample, reply, gate.languages);
    return { outcome: classifySampleResult({ sample, reply, verdict }), sample, reply };
  } catch {
    return { outcome: 'refused', sample };
  }
}
