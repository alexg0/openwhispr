import { AppGroupStorage } from '../../modules/app-group-storage/src';
import { keepsSuccessfulAudio, keepTakeAudio, keptTakeAudioFor } from './keptTakeAudio';
import { decodeNativeTakeContext } from './nativeKeyboardContext';

/**
 * Copies a confirmed winner's recording aside for the seven-day keep, before its owner releases
 * it. Every release path ends in `releaseWinnerAudio`, which calls this, so app, keyboard handoff,
 * direct keyboard, outbox and recovery winners are kept the same way. App Home takes carry the flag
 * in their context; a keyboard take (direct takes carry none) follows the setting as it stands. A
 * take with no readable context has no proof it was a dictation, so it is never kept.
 * Notes and uploads never keep. `mayKeep` is the caller's ownership check, read again after the
 * copy; by default the copy stands only while the same winner is still the take's.
 */
export async function keepWinnerAudio(
  id: string,
  options: { version?: string; mayKeep?: () => boolean } = {},
): Promise<void> {
  try {
    const authority = AppGroupStorage.takeAuthority;
    if (keptTakeAudioFor(id)) return;
    const raw = authority.readContext(id);
    const context = raw ? decodeNativeTakeContext(raw) : null;
    const wanted = context
      ? context.keepAudio === true || (context.source === 'keyboard' && keepsSuccessfulAudio())
      : false;
    if (!wanted) return;
    const sourceUri = await authority.readAudio(id);
    if (!sourceUri) return;
    const stillTheWinner = () =>
      options.version === undefined || authority.readWinner(id)?.version === options.version;
    await keepTakeAudio({
      id,
      sourceUri,
      mayKeep: () => stillTheWinner() && (options.mayKeep?.() ?? true),
    });
  } catch {
    // A copy that can't be made never holds up the winner's own release.
  }
}
