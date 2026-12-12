import { AppGroupStorage } from '../../modules/app-group-storage/src';

/**
 * How long the keyboard's microphone stays open after a take, and what a take does to other
 * audio during a dictation take. The App Group is the only store: WarmMicPolicy.swift reads these
 * keys in the app, and the keyboard snapshot carries the pause choice as `pauseOtherAudioDictation`
 * (subscribe through `subscribePausesOtherAudio`). The voice assistant keeps its own preference
 * (`keyboardDirectPauseAudio`, the snapshot's `pauseOtherAudio`).
 */
export const WARM_MIC_KEYS = {
  micTime: 'warm_mic_seconds',
  bluetoothTime: 'warm_mic_bluetooth_seconds',
  pauseOtherAudio: 'pause_other_audio',
} as const;

export type MicTime = '0' | '60' | '300' | '600' | '1800';
export type BluetoothMicTime = '0' | '30' | '60' | '300' | 'same';

export const MIC_TIME_OPTIONS: { value: MicTime; label: string }[] = [
  { value: '0', label: 'Right after' },
  { value: '60', label: '1 minute' },
  { value: '300', label: '5 minutes' },
  { value: '600', label: '10 minutes' },
  { value: '1800', label: '30 minutes' },
];

export const BLUETOOTH_MIC_TIME_OPTIONS: { value: BluetoothMicTime; label: string }[] = [
  { value: '0', label: 'Right after' },
  { value: '30', label: '30 seconds' },
  { value: '60', label: '1 minute' },
  { value: '300', label: '5 minutes' },
  { value: 'same', label: 'Same as mic' },
];

function stored<Value extends string>(
  key: string,
  options: { value: Value }[],
  fallback: Value,
): Value {
  const raw = AppGroupStorage.getItem(key);
  return options.find((option) => option.value === raw)?.value ?? fallback;
}

export function micTime(): MicTime {
  return stored(WARM_MIC_KEYS.micTime, MIC_TIME_OPTIONS, '600');
}

export function bluetoothMicTime(): BluetoothMicTime {
  return stored(WARM_MIC_KEYS.bluetoothTime, BLUETOOTH_MIC_TIME_OPTIONS, '60');
}

export function pausesOtherAudio(): boolean {
  return AppGroupStorage.getItem(WARM_MIC_KEYS.pauseOtherAudio) === '1';
}

/** Each setter returns false when the choice couldn't be saved. */
export function setMicTime(value: MicTime): boolean {
  const saved = AppGroupStorage.setItem(WARM_MIC_KEYS.micTime, value);
  if (saved) AppGroupStorage.refreshWarmMicTimer();
  return saved;
}

export function setBluetoothMicTime(value: BluetoothMicTime): boolean {
  return AppGroupStorage.setItem(WARM_MIC_KEYS.bluetoothTime, value);
}

const pauseListeners = new Set<() => void>();

/** The App Group isn't observable, so the keyboard snapshot learns of a change through this. */
export function subscribePausesOtherAudio(listener: () => void): () => void {
  pauseListeners.add(listener);
  return () => {
    pauseListeners.delete(listener);
  };
}

export function setPausesOtherAudio(value: boolean): boolean {
  const saved = AppGroupStorage.setItem(WARM_MIC_KEYS.pauseOtherAudio, value ? '1' : '0');
  if (saved) pauseListeners.forEach((listener) => listener());
  return saved;
}
