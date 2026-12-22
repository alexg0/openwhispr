import { eq } from 'drizzle-orm';
import { dictionaryEntries } from '@/db/schema';
import { createMemoryRepository, type TestDb } from '@/data/local/__tests__/testDb';

let mockDatabase: TestDb;
jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
}));
jest.mock('@/sync/syncEngine', () => ({ requestSync: jest.fn() }));

import { useDictionaryStore } from '../useDictionaryStore';

const SHARED_AT = '2026-10-20T09:00:00.000Z';

const insertRow = (overrides: Partial<typeof dictionaryEntries.$inferInsert> = {}): void => {
  mockDatabase
    .insert(dictionaryEntries)
    .values({
      word: 'Grafana',
      source: 'manual',
      clientDictId: 'client-1',
      remoteId: 'remote-1',
      sharedAt: SHARED_AT,
      pendingSync: 0,
      ...overrides,
    })
    .run();
};

const readRow = (): typeof dictionaryEntries.$inferSelect | undefined =>
  mockDatabase
    .select()
    .from(dictionaryEntries)
    .where(eq(dictionaryEntries.clientDictId, 'client-1'))
    .get();

beforeEach(() => {
  mockDatabase = createMemoryRepository().db;
  useDictionaryStore.getState().reset();
});

describe('taking a moved word back', () => {
  it('an explicit re-add clears shared_at and queues the clear', async () => {
    insertRow();

    useDictionaryStore.getState().addWords('Grafana');

    expect(readRow()).toMatchObject({ sharedAt: null, sharedAtCleared: 1, pendingSync: 1 });
    expect(useDictionaryStore.getState().entries).toEqual([
      expect.objectContaining({ word: 'Grafana', sharedAt: null }),
    ]);
  });

  it('a learned word never takes a moved word back', () => {
    insertRow();

    useDictionaryStore.getState().addLearnedWords(['Grafana']);

    expect(readRow()).toMatchObject({ sharedAt: SHARED_AT, sharedAtCleared: 0, pendingSync: 0 });
  });

  it('restoring a deleted moved word clears shared_at and queues the clear', () => {
    insertRow({ deletedAt: '2026-10-21 00:00:00', pendingSync: 1 });

    useDictionaryStore.getState().addWords('Grafana');

    expect(readRow()).toMatchObject({
      deletedAt: null,
      sharedAt: null,
      sharedAtCleared: 1,
      pendingSync: 1,
    });
  });

  // As desktop's restore does: a revived word is personal, whatever the server
  // last said about it, so the clear is always pushed.
  it('restoring any deleted word queues the clear', () => {
    insertRow({ deletedAt: '2026-10-21 00:00:00', pendingSync: 1, sharedAt: null });

    useDictionaryStore.getState().addLearnedWords(['Grafana']);

    expect(readRow()).toMatchObject({ deletedAt: null, sharedAt: null, sharedAtCleared: 1 });
  });

  it('re-adding a personal word that was never moved changes nothing', () => {
    insertRow({ sharedAt: null });

    useDictionaryStore.getState().addWords('Grafana');

    expect(readRow()).toMatchObject({ sharedAt: null, sharedAtCleared: 0, pendingSync: 0 });
  });
});

// OPEN-22: words the keyboard judged were fixed are added flagged Auto-added; Keep makes one a
// manual word and Remove stops the same word coming back.
describe('auto-added words', () => {
  it('adds a candidate as a learned word flagged with why it was added', () => {
    const added = useDictionaryStore
      .getState()
      .addAutoAddedWords([{ word: 'Grafana', reason: 'speech' }]);

    expect(added).toBe(1);
    expect(useDictionaryStore.getState().entries).toEqual([
      expect.objectContaining({
        word: 'Grafana',
        source: 'learned',
        autoAdded: true,
        autoReason: 'speech',
      }),
    ]);
  });

  it('skips a word already in the dictionary, in any case', () => {
    insertRow({ word: 'Grafana', sharedAt: null });

    const added = useDictionaryStore
      .getState()
      .addAutoAddedWords([{ word: 'grafana', reason: 'speech' }]);

    expect(added).toBe(0);
    expect(mockDatabase.select().from(dictionaryEntries).all()).toEqual([
      expect.objectContaining({ word: 'Grafana', source: 'manual', autoAdded: 0 }),
    ]);
  });

  it('Keep makes it a manual word that syncs as one', () => {
    useDictionaryStore.getState().addAutoAddedWords([{ word: 'kubectl', reason: 'cleanup' }]);

    useDictionaryStore.getState().keepWord('kubectl');

    expect(useDictionaryStore.getState().entries).toEqual([
      expect.objectContaining({ word: 'kubectl', source: 'manual', autoAdded: false }),
    ]);
  });

  it('Keep leaves a word the user typed themselves alone', () => {
    useDictionaryStore.getState().addWords('Grafana');

    useDictionaryStore.getState().keepWord('Grafana');

    expect(useDictionaryStore.getState().entries[0]).toMatchObject({ source: 'manual' });
  });

  it('Remove drops it, and the same fix later does not bring it back', () => {
    useDictionaryStore.getState().addAutoAddedWords([{ word: 'Grafana', reason: 'speech' }]);

    useDictionaryStore.getState().removeWord('Grafana');
    // Even once the tombstone has synced and gone.
    mockDatabase.delete(dictionaryEntries).run();
    const again = useDictionaryStore
      .getState()
      .addAutoAddedWords([{ word: 'Grafana', reason: 'speech' }]);

    expect(again).toBe(0);
    expect(useDictionaryStore.getState().entries).toEqual([]);
  });

  it('adding the word by hand after removing it lets it be auto-added no more, but it stays', () => {
    useDictionaryStore.getState().addAutoAddedWords([{ word: 'Grafana', reason: 'speech' }]);
    useDictionaryStore.getState().removeWord('Grafana');

    useDictionaryStore.getState().addWords('Grafana');

    expect(useDictionaryStore.getState().entries).toEqual([
      expect.objectContaining({ word: 'Grafana', source: 'manual', autoAdded: false }),
    ]);
  });
});
