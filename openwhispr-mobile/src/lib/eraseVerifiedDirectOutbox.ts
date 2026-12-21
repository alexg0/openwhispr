import * as Crypto from 'expo-crypto';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { StorageService } from '../services/storage/StorageService';

/**
 * Deletes the keyboard direct-outbox recordings a Clear or a settled take covers, only after
 * native code proves, against this exact History snapshot, that no other record owns the files.
 * History is read again after the digest and before native code runs, and a change there removes
 * nothing. A change during the native call is reported after the fact: the proof held for the
 * snapshot it was given, so the caller must treat the erasure as incomplete.
 */
export async function eraseVerifiedDirectOutbox(): Promise<void> {
  const history = JSON.stringify(await StorageService.getTranscripts());
  const revision = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed before the direct outbox was erased.');
  }
  await AppGroupStorage.takeAuthority.eraseCoveredDirectOutbox(history, revision);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed while the direct outbox was erased.');
  }
}

/**
 * Deletes one drained keyboard recording only after native code proves, against this exact
 * History snapshot, that no other record, such as a legacy row that still names the file, owns
 * any file of its group. Throws, with the files left in place, when the proof refuses.
 */
export async function eraseVerifiedDirectOutboxJob(jobId: string): Promise<void> {
  const history = JSON.stringify(await StorageService.getTranscripts());
  const revision = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, history);
  if (JSON.stringify(await StorageService.getTranscripts()) !== history) {
    throw new Error('History changed before the direct recording was erased.');
  }
  await AppGroupStorage.takeAuthority.eraseDirectOutboxJob(jobId, history, revision);
}
