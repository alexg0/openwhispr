import * as Crypto from 'expo-crypto';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { StorageService } from '../services/storage/StorageService';

/**
 * Erases the recordings of covered takes only after native code proves, against this exact
 * History snapshot, that no other record owns them. Returns the takes it refused. History is read
 * again after the digest and before native code runs, and a change there removes nothing. A change
 * during the native call is an error after the fact: the proof held for the snapshot it was given,
 * so the caller treats the erasure as incomplete.
 */
export async function erasePendingVerifiedAudio(): Promise<string[]> {
  const history = JSON.stringify(await StorageService.getTranscripts());
  const revision = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed before covered audio was erased.');
  }
  const refused = await AppGroupStorage.takeAuthority.erasePendingAudio(history, revision);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed while covered audio was erased.');
  }
  return refused;
}
