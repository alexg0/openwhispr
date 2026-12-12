import * as Crypto from 'expo-crypto';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { StorageService } from '../services/storage/StorageService';

/**
 * Erases the recordings of covered takes only after native code proves, against this exact
 * History snapshot, that no other record owns them. Returns the takes it refused. A History that
 * changes while the proof runs is an error: the deletion may already have been proved against
 * rows that are gone, so the caller treats the erasure as incomplete.
 */
export async function erasePendingVerifiedAudio(): Promise<string[]> {
  const history = JSON.stringify(await StorageService.getTranscripts());
  const revision = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history);
  const refused = await AppGroupStorage.takeAuthority.erasePendingAudio(history, revision);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed while covered audio was erased.');
  }
  return refused;
}
