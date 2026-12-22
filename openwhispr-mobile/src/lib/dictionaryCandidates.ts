import type { AutoAddCandidate } from '@/store/useDictionaryStore';

interface KeyboardCandidate {
  word?: unknown;
  reason?: unknown;
  account?: unknown;
}

function parse(json: string): KeyboardCandidate[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as KeyboardCandidate[]) : [];
  } catch {
    return [];
  }
}

/**
 * Takes the words the keyboard judged were fixed after a take and adds them to the dictionary
 * flagged Auto-added. The file is always emptied, so words judged while Auto-learn was off, or
 * under another account, are dropped rather than waiting for a later switch. Returns how many
 * words were added.
 */
export function importDictionaryCandidates(): number {
  try {
    return importCandidates();
  } catch {
    // Dictation and foregrounding never fail over a convenience; the words stay with the keyboard.
    return 0;
  }
}

function importCandidates(): number {
  // Loaded on first use: these open the native module and the database, which launch paths that
  // only resume the app must not wait on.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { AppGroupStorage } =
    require('../../modules/app-group-storage/src') as typeof import('../../modules/app-group-storage/src');
  const { useAuthStore } = require('@/store/useAuthStore') as typeof import('@/store/useAuthStore');
  const { useConfigStore } =
    require('@/store/useConfigStore') as typeof import('@/store/useConfigStore');
  const { useDictionaryStore } =
    require('@/store/useDictionaryStore') as typeof import('@/store/useDictionaryStore');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const drained = parse(AppGroupStorage.drainDictionaryCandidates());
  if (drained.length === 0) return 0;
  if (!(useConfigStore.getState().config?.autoLearnCorrections ?? true)) return 0;
  const signedIn = useAuthStore.getState().user?.id ?? null;
  const accepted: AutoAddCandidate[] = [];
  for (const item of drained) {
    if (typeof item.word !== 'string') continue;
    if (item.reason !== 'speech' && item.reason !== 'cleanup') continue;
    if (typeof item.account === 'string' && item.account !== signedIn) continue;
    accepted.push({ word: item.word, reason: item.reason });
  }
  if (accepted.length === 0) return 0;
  require('@/store/useDictionaryStore') as typeof import('@/store/useDictionaryStore');
  return useDictionaryStore.getState().addAutoAddedWords(accepted);
}
