import * as Crypto from 'expo-crypto';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { StorageService } from '../services/storage/StorageService';

/**
 * Deletes the keyboard direct-outbox recordings a Clear or a settled take covers, only after
 * native code proves, against this exact History snapshot, that no other record owns the files.
 * A History that changes while the proof runs refuses the deletion; nothing is removed.
 */
export async function eraseVerifiedDirectOutbox(): Promise<void> {
  const history = JSON.stringify(await StorageService.getTranscripts());
  const revision = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history);
  await AppGroupStorage.takeAuthority.eraseCoveredDirectOutbox(history, revision);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed while the direct outbox was erased.');
  }
}
