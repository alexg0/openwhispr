import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { useAuthStore } from '@/store/useAuthStore';
import { useConfigStore } from '@/store/useConfigStore';
import { useDictionaryStore, type AutoAddCandidate } from '@/store/useDictionaryStore';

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
  return useDictionaryStore.getState().addAutoAddedWords(accepted);
}
