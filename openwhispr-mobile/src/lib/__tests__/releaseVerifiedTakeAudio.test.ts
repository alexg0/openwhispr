import { releaseVerifiedTakeAudio } from '../releaseVerifiedTakeAudio';
import type { Transcript } from '../../types';

const row: Transcript = {
  id: '1700000000000-abc',
  text: 'We met Monday.',
  originalText: 'we met monday',
  createdAt: 1700000000000,
  updatedAt: 1700000001000,
  provider: 'cloud',
  status: 'completed',
};

it('only finishes verified erasure against the same History snapshot that began it', async () => {
  let history = [row];
  const snapshots: string[] = [];
  const authority = {
    beginVerifiedAudioErasure: async (_id: string, _version: string | null, snapshot: string) => {
      snapshots.push(snapshot);
    },
    finishVerifiedAudioErasure: async (_id: string, snapshot: string) => {
      snapshots.push(snapshot);
      return true;
    },
  };
  const read = async () => history;
  const revision = async (snapshot: string) => `revision:${snapshot}`;
  expect(await releaseVerifiedTakeAudio(authority, row.id, 'winner-42', read, revision)).toBe(true);
  expect(snapshots).toEqual([JSON.stringify([row]), JSON.stringify([row])]);

  snapshots.length = 0;
  authority.beginVerifiedAudioErasure = async (_id, _version, snapshot) => {
    snapshots.push(snapshot);
    history = [{ ...row, audioUrl: 'file:///cache/transcript-audio/1700000000000-abc.m4a' }];
  };
  expect(await releaseVerifiedTakeAudio(authority, row.id, 'winner-42', read, revision)).toBe(
    false,
  );
  expect(snapshots).toEqual([JSON.stringify([row])]);
});
