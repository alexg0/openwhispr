import { StorageService } from '../services/storage/StorageService';
import { useConfigStore } from '../store/useConfigStore';
import {
  deleteManagedTranscriptAudio,
  extensionForAudio,
  isManagedTranscriptAudioUri,
  plannedTranscriptAudioUri,
  retainTranscriptAudio,
} from './transcriptAudio';

export const KEPT_AUDIO_MS = 7 * 24 * 60 * 60 * 1000;

export interface KeptTakeAudio {
  id: string;
  /** Unset for a native copy, which is addressed by id. */
  uri?: string;
  /** Which writer made the copy, so erasure uses it whatever backend is available now; entries from before this field name the cache by their uri. */
  backend?: 'native' | 'cache';
  expiresAt: number;
  /** Written before the copy starts, so a crash leaves a file the index already names. */
  pending?: boolean;
}

// The index is separate from History rows: a native take's recording is released by its ownership
// proof, so a kept copy is another file this index alone owns. Index changes run one at a time on
// a fresh read, and an erasure that lands while a copy is being made cancels that copy.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => undefined);
  return run;
}

// Advances whenever every copy is erased (Clear, an account switch), so a finalizer that began
// before it can tell its own keep would land after the erasure.
let wholeIndexEpoch = 0;
export function keptAudioEpoch(): number {
  return wholeIndexEpoch;
}

const copying = new Set<string>();
// Copies an erasure asked to stop; their writer deletes the file it published.
const cancelledCopies = new Set<string>();

/**
 * The saved index, or null when it cannot be read. An unreadable index is not an empty one: it
 * may still name files this index alone can erase, so nothing writes over it.
 */
function readIndex(): KeptTakeAudio[] | null {
  try {
    const parsed: unknown = StorageService.loadKeptTakeAudio();
    if (!Array.isArray(parsed)) return null;
    const entries = parsed.filter(
      (entry): entry is KeptTakeAudio =>
        typeof entry?.id === 'string' && Number.isFinite(entry.expiresAt),
    );
    return entries.length === parsed.length ? entries : null;
  } catch {
    return null;
  }
}

function read(): KeptTakeAudio[] {
  return readIndex() ?? [];
}

function write(entries: KeptTakeAudio[]): void {
  StorageService.saveKeptTakeAudio(entries);
}

export function listKeptTakeAudio(): KeptTakeAudio[] {
  return read();
}

export function keptTakeAudioFor(id: string, now = Date.now()): KeptTakeAudio | undefined {
  return read().find((entry) => entry.id === id && !entry.pending && entry.expiresAt > now);
}

// Loaded on use: the native module is absent outside iOS and in suites that never touch audio.
function nativeFiles() {
  try {
    const { AppGroupStorage } =
      require('../../modules/app-group-storage/src') as typeof import('../../modules/app-group-storage/src');
    return AppGroupStorage.keptAudio?.available() ? AppGroupStorage.keptAudio : null;
  } catch {
    return null;
  }
}

async function removeCopy(entry: KeptTakeAudio): Promise<boolean> {
  try {
    if (entry.backend === 'native') {
      // A missing native module is not an erasure: the file may still exist and the entry stays listed.
      const native = nativeFiles();
      return native ? await native.erase(entry.id) : false;
    }
    if (entry.backend === 'cache' || (!entry.backend && isManagedTranscriptAudioUri(entry.uri))) {
      if (!entry.uri) return false;
      await deleteManagedTranscriptAudio(entry.uri);
      return true;
    }
    // An entry from before the writer was recorded whose path is not a cache path was made by the
    // native writer, which erases by id and says whether anything is left. Only that answer counts.
    const native = nativeFiles();
    return native ? await native.erase(entry.id) : false;
  } catch {
    return false;
  }
}

/** Entries whose file could not be removed; they stay listed as already expired and are retried. */
async function erase(entries: KeptTakeAudio[]): Promise<KeptTakeAudio[]> {
  const stuck: KeptTakeAudio[] = [];
  for (const entry of entries) {
    if (!(await removeCopy(entry))) stuck.push({ ...entry, pending: false, expiresAt: 0 });
  }
  return stuck;
}

/**
 * Copies a take's recording aside; the source is left for its own owner to release. `mayKeep` is
 * the take's ownership check, read before the copy and again once it exists, so a Clear, a delete
 * or an account change that lands meanwhile leaves no copy behind.
 */
export async function keepTakeAudio(input: {
  id: string;
  sourceUri: string;
  fileName?: string;
  mimeType?: string;
  mayKeep?: () => boolean;
  now?: number;
}): Promise<void> {
  if (input.mayKeep && !input.mayKeep()) return;
  if (readIndex() === null) return;
  const now = input.now ?? Date.now();
  const names = {
    transcriptId: `kept-${input.id}`,
    audioFileName: input.fileName,
    audioMimeType: input.mimeType,
  };
  const native = nativeFiles();
  const backend = native ? 'native' : 'cache';
  const plannedUri = native ? undefined : plannedTranscriptAudioUri(input.sourceUri, names);
  copying.add(input.id);
  try {
    // Synchronous, so an erasure issued right after this call already sees the entry and cancels.
    write([
      ...read().filter((entry) => entry.id !== input.id),
      {
        id: input.id,
        uri: plannedUri,
        backend,
        expiresAt: now + KEPT_AUDIO_MS,
        pending: true,
      },
    ]);
    let uri: string | undefined;
    let copyFailed = false;
    try {
      uri = native
        ? await native.keep(
            input.id,
            input.sourceUri,
            extensionForAudio({
              audioUrl: input.sourceUri,
              audioFileName: input.fileName,
              audioMimeType: input.mimeType,
            }),
          )
        : await retainTranscriptAudio(input.sourceUri, {
            ...names,
            keepSource: true,
            copyManaged: true,
          });
    } catch {
      copyFailed = true;
    }
    await serial(async () => {
      const entries = read();
      const entry = entries.find((candidate) => candidate.id === input.id);
      const cancelled =
        copyFailed || cancelledCopies.has(input.id) || (input.mayKeep ? !input.mayKeep() : false);
      if (!entry) {
        // An erasure took the entry while the copy ran; the file it made goes too.
        if (!copyFailed && !(await removeCopy({ id: input.id, uri, backend, expiresAt: 0 }))) {
          // The file outlived its record; list it again so the next sweep retries the unlink.
          write([
            ...read().filter((candidate) => candidate.id !== input.id),
            { id: input.id, uri, backend, expiresAt: 0 },
          ]);
        }
        return;
      }
      if (cancelled) {
        const stuck = await erase([{ ...entry, uri: uri ?? entry.uri }]);
        write([...read().filter((candidate) => candidate.id !== input.id), ...stuck]);
        return;
      }
      write([
        ...entries.filter((candidate) => candidate.id !== input.id),
        { id: input.id, uri: uri ?? entry.uri, backend, expiresAt: entry.expiresAt },
      ]);
    });
  } finally {
    copying.delete(input.id);
    cancelledCopies.delete(input.id);
  }
}

/**
 * Deletes every copy past its seven days, every one a crash left half-made, and every one an
 * earlier erasure could not remove; a copy that still can't be erased stays listed for the next
 * sweep.
 */
export async function sweepKeptTakeAudio(now = Date.now()): Promise<boolean> {
  return serial(async () => {
    if (readIndex() === null) return false;
    // A copy this process is still making belongs to its writer, which publishes or erases it;
    // after a restart nothing is copying, so its leftover entry is swept like any other.
    const doomed = read().filter(
      (entry) =>
        !copying.has(entry.id) &&
        (entry.expiresAt <= now || (entry.pending && !copying.has(entry.id))),
    );
    if (doomed.length === 0) return read().every((entry) => entry.expiresAt > now);
    const stuck = await erase(doomed);
    write([...read().filter((entry) => !doomed.some((gone) => gone.id === entry.id)), ...stuck]);
    return stuck.length === 0;
  });
}

/**
 * Deletes the copies of the given takes, or of every take when none are named (Clear). Resolves
 * to whether every copy is gone; one that could not be erased stays listed for the next sweep.
 */
export async function eraseKeptTakeAudio(ids?: readonly string[]): Promise<boolean> {
  if (!ids) wholeIndexEpoch += 1;
  return serial(async () => {
    const entries = readIndex();
    if (entries === null) return false;
    const doomed = entries.filter((entry) => !ids || ids.includes(entry.id));
    if (doomed.length === 0) return true;
    // A copy still being made stays listed as expired until its writer has erased what it
    // published, so a stop or a failed unlink there still leaves the sweep a record to find.
    const inFlight = doomed.filter((entry) => entry.pending && copying.has(entry.id));
    inFlight.forEach((entry) => cancelledCopies.add(entry.id));
    const stuck = await erase(doomed.filter((entry) => !inFlight.includes(entry)));
    write([
      ...read().filter((entry) => !doomed.some((gone) => gone.id === entry.id)),
      ...stuck,
      ...inFlight.map((entry) => ({ ...entry, expiresAt: 0 })),
    ]);
    if (inFlight.length > 0) return false;
    return stuck.length === 0;
  });
}

export function keepsSuccessfulAudio(): boolean {
  return useConfigStore.getState().config?.keepSuccessfulAudio !== false;
}
