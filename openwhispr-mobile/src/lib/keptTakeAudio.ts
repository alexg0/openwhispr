import { StorageService } from '../services/storage/StorageService';
import { useConfigStore } from '../store/useConfigStore';
import { deleteManagedTranscriptAudio, retainTranscriptAudio } from './transcriptAudio';

export const KEPT_AUDIO_MS = 7 * 24 * 60 * 60 * 1000;

export interface KeptTakeAudio {
  id: string;
  uri: string;
  expiresAt: number;
}

// The index is separate from History rows: a native take's row is checked byte for byte against its
// winner, and the take's own recording is released by the ownership proof, so a kept copy is
// another file this index alone owns.
function read(): KeptTakeAudio[] {
  try {
    const parsed: unknown = StorageService.loadKeptTakeAudio();
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is KeptTakeAudio =>
            typeof entry?.id === 'string' &&
            typeof entry.uri === 'string' &&
            Number.isFinite(entry.expiresAt),
        )
      : [];
  } catch {
    return [];
  }
}

function write(entries: KeptTakeAudio[]): void {
  StorageService.saveKeptTakeAudio(entries);
}

export function listKeptTakeAudio(): KeptTakeAudio[] {
  return read();
}

export function keptTakeAudioFor(id: string, now = Date.now()): KeptTakeAudio | undefined {
  return read().find((entry) => entry.id === id && entry.expiresAt > now);
}

/** Copies a settled take's recording aside; the source is left for its own owner to release. */
export async function keepTakeAudio(input: {
  id: string;
  sourceUri: string;
  fileName?: string;
  mimeType?: string;
  now?: number;
}): Promise<void> {
  const now = input.now ?? Date.now();
  const uri = await retainTranscriptAudio(input.sourceUri, {
    transcriptId: `kept-${input.id}`,
    audioFileName: input.fileName,
    audioMimeType: input.mimeType,
    keepSource: true,
    copyManaged: true,
  });
  write([
    ...read().filter((entry) => entry.id !== input.id),
    { id: input.id, uri, expiresAt: now + KEPT_AUDIO_MS },
  ]);
}

async function erase(entries: KeptTakeAudio[]): Promise<KeptTakeAudio[]> {
  const stuck: KeptTakeAudio[] = [];
  for (const entry of entries) {
    try {
      await deleteManagedTranscriptAudio(entry.uri);
    } catch {
      stuck.push(entry);
    }
  }
  return stuck;
}

/** Deletes every copy past its seven days; one that can't be erased stays listed for the next sweep. */
export async function sweepKeptTakeAudio(now = Date.now()): Promise<void> {
  const entries = read();
  const expired = entries.filter((entry) => entry.expiresAt <= now);
  if (expired.length === 0) return;
  const stuck = await erase(expired);
  write([...entries.filter((entry) => entry.expiresAt > now), ...stuck]);
}

/** Deletes the copies of the given takes, or of every take when none are named (Clear). */
export async function eraseKeptTakeAudio(ids?: readonly string[]): Promise<void> {
  const entries = read();
  const doomed = entries.filter((entry) => !ids || ids.includes(entry.id));
  if (doomed.length === 0) return;
  const stuck = await erase(doomed);
  write([...entries.filter((entry) => !doomed.includes(entry)), ...stuck]);
}

export function keepsSuccessfulAudio(): boolean {
  return useConfigStore.getState().config?.keepSuccessfulAudio !== false;
}
