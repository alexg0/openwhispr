import * as Crypto from 'expo-crypto';
import { StorageService } from '../services/storage/StorageService';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { keepWinnerAudio } from './keepWinnerAudio';
import { releaseVerifiedTakeAudio, type VerifiedAudioErasure } from './releaseVerifiedTakeAudio';

/**
 * Releases a settled take's retained audio through the fence-bound ownership proof, against the
 * History saved right now. Returns false, removing nothing, when History moved while it was read.
 */
export async function releaseWinnerAudio(
  authority: VerifiedAudioErasure,
  id: string,
  version: string,
): Promise<boolean> {
  if (!AppGroupStorage.takeAuthority.readWinner(id)?.silent) await keepWinnerAudio(id, { version });
  return releaseVerifiedTakeAudio(
    authority,
    id,
    version,
    () => StorageService.getTranscripts(),
    (history) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history),
  );
}
