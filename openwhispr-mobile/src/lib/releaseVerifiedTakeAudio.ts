import type { Transcript } from '../types';

export interface VerifiedAudioErasure {
  beginVerifiedAudioErasure(
    id: string,
    version: string | null,
    history: string,
    revision: string,
  ): Promise<unknown>;
  finishVerifiedAudioErasure(id: string, history: string, revision: string): Promise<boolean>;
}

export async function releaseVerifiedTakeAudio(
  authority: VerifiedAudioErasure,
  id: string,
  version: string,
  readHistory: () => Promise<Transcript[]>,
  revision: (history: string) => Promise<string>,
): Promise<boolean> {
  const history = JSON.stringify(await readHistory());
  const digest = await revision(history);
  if (JSON.stringify(await readHistory()) !== history) return false;
  await authority.beginVerifiedAudioErasure(id, version, history, digest);
  if (JSON.stringify(await readHistory()) !== history) return false;
  return authority.finishVerifiedAudioErasure(id, history, digest);
}
