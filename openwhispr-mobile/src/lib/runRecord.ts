import type { RunRecord, RunStage } from '@/types';

const STAGE_NAMES: Record<RunStage, string> = {
  transcription: 'Transcription',
  cleanup: 'Cleanup',
  translation: 'Translation',
};

function stage(label: string, model: string | undefined, ms: number | undefined): string | null {
  const name = model?.trim();
  const time = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  if (!name && time === undefined) return null;
  return `${name || label}${time === undefined ? '' : ` ${(time / 1000).toFixed(1)}s`}`;
}

export function formatRunLine(run: RunRecord): string {
  const parts = [
    stage('Transcription', run.speechModel, run.transcribeMs),
    stage('Cleanup', run.textModel, run.cleanupMs),
    stage('Translation', run.translationModel, run.translateMs),
  ].filter((part): part is string => part !== null);
  for (const fallback of run.fallbacks ?? []) {
    const reason = fallback.reason.trim();
    if (reason) parts.push(`${STAGE_NAMES[fallback.stage]} fallback: ${reason}`);
  }
  return parts.join(' · ');
}
