import { requireNativeModule } from 'expo';
import { Platform } from 'react-native';

export interface GuardedUploadIdentity {
  takeId: string;
  attempt: number;
  transferId: string;
  unit: string;
}

export interface BackgroundUploadOptions {
  url: string;
  fileUri: string;
  fileFieldName?: string;
  fileMimeType?: string;
  fileName?: string;
  parameters?: Record<string, string>;
  headers?: Record<string, string>;
  timeoutSeconds?: number;
  guardedTake?: GuardedUploadIdentity;
  guardedPurpose?: 'cloudTranscribe' | 'cloudFused';
}

export interface BackgroundUploadResult {
  status: number;
  body: string;
  uploadMs?: number;
  bodyBuildMs?: number;
}

export interface ProviderRequestOptions {
  requestId: string;
  routeSnapshot?: string;
  recoveryAudioUri?: string;
  url: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  fileUri?: string;
  fileFieldName?: string;
  fileMimeType?: string;
  fileName?: string;
  parameters?: Record<string, string>;
  /** Array fields, sent as one `name[]` part per value. */
  listParameters?: Record<string, string[]>;
  timeoutSeconds?: number;
  guardedTake?: GuardedUploadIdentity;
}

type NativeProviderRequestOptions = Omit<ProviderRequestOptions, 'guardedTake'> & {
  guardedTakeId?: string;
  guardedAttempt?: number;
  guardedTransferId?: string;
  guardedUnit?: string;
};

export interface ProviderRequestResult {
  status: number;
  body: string;
  url: string;
  headers: Record<string, string>;
  promptUnsupported?: boolean;
}

interface NativeBackgroundUploader {
  supportsGuardedTake?(): boolean;
  supportsGuardedProvider?(): boolean;
  listProviderRecoveryJobIds?(): string[];
  clearProviderRecovery?(jobId: string): void;
  requestProvider(options: NativeProviderRequestOptions): Promise<ProviderRequestResult>;
  cancelProviderRequest(requestId: string): void;
  upload(options: {
    url: string;
    fileUri: string;
    fileFieldName: string;
    fileMimeType: string;
    fileName?: string;
    parameters: Record<string, string>;
    headers: Record<string, string>;
    timeoutSeconds?: number;
    guardedTakeId?: string;
    guardedAttempt?: number;
    guardedTransferId?: string;
    guardedUnit?: string;
    guardedPurpose?: 'cloudTranscribe' | 'cloudFused';
  }): Promise<BackgroundUploadResult>;
}

const NativeModule: NativeBackgroundUploader | null =
  Platform.OS === 'ios' ? requireNativeModule('BackgroundUploader') : null;

export const BackgroundUploader = {
  listProviderRecoveryJobIds(): string[] {
    if (Platform.OS !== 'ios') return [];
    if (!NativeModule?.listProviderRecoveryJobIds)
      throw new Error('The provider recovery inventory is unavailable.');
    const ids = NativeModule.listProviderRecoveryJobIds();
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id || id.length > 128))
      throw new Error('The provider recovery inventory is unreadable.');
    return ids;
  },

  clearProviderRecovery(jobId: string): boolean {
    if (Platform.OS === 'ios' && !NativeModule?.clearProviderRecovery)
      throw new Error('Provider recovery erasure is unavailable.');
    if (!NativeModule?.clearProviderRecovery) return false;
    NativeModule.clearProviderRecovery(jobId);
    return true;
  },

  async requestProvider(options: ProviderRequestOptions): Promise<ProviderRequestResult> {
    if (!NativeModule?.requestProvider)
      throw Object.assign(new Error('Provider requests require an updated iOS native build'), {
        code: 'PROVIDER_TRANSPORT_UNAVAILABLE',
      });
    const { guardedTake, ...request } = options;
    if (guardedTake === undefined) return NativeModule.requestProvider(request);
    if (
      !guardedTake ||
      !guardedTake.takeId ||
      !Number.isSafeInteger(guardedTake.attempt) ||
      guardedTake.attempt < 0 ||
      !guardedTake.transferId ||
      !guardedTake.unit ||
      NativeModule.supportsGuardedProvider?.() !== true
    ) {
      throw Object.assign(new Error('Guarded provider identity or native support is unavailable'), {
        code: 'PROVIDER_ADMISSION_DENIED',
      });
    }
    return NativeModule.requestProvider({
      ...request,
      guardedTakeId: guardedTake.takeId,
      guardedAttempt: guardedTake.attempt,
      guardedTransferId: guardedTake.transferId,
      guardedUnit: guardedTake.unit,
    });
  },

  cancelProviderRequest(requestId: string): void {
    NativeModule?.cancelProviderRequest?.(requestId);
  },

  isAvailable(): boolean {
    return NativeModule !== null;
  },

  async upload(options: BackgroundUploadOptions): Promise<BackgroundUploadResult> {
    if (!NativeModule) {
      throw new Error('BackgroundUploader is only available on iOS');
    }
    if (options.guardedTake !== undefined) {
      const guard = options.guardedTake;
      if (
        !guard ||
        !guard.takeId ||
        !Number.isSafeInteger(guard.attempt) ||
        guard.attempt < 0 ||
        !guard.transferId ||
        !guard.unit ||
        NativeModule.supportsGuardedTake?.() !== true
      ) {
        throw Object.assign(new Error('Guarded upload identity or native support is unavailable'), {
          code: 'BG_UPLOAD_GUARD_UNAVAILABLE',
        });
      }
    }
    return NativeModule.upload({
      url: options.url,
      fileUri: options.fileUri,
      fileFieldName: options.fileFieldName ?? 'file',
      fileMimeType: options.fileMimeType ?? 'application/octet-stream',
      fileName: options.fileName,
      parameters: options.parameters ?? {},
      headers: options.headers ?? {},
      timeoutSeconds: options.timeoutSeconds,
      guardedTakeId: options.guardedTake?.takeId,
      guardedAttempt: options.guardedTake?.attempt,
      guardedTransferId: options.guardedTake?.transferId,
      guardedUnit: options.guardedTake?.unit,
      guardedPurpose: options.guardedPurpose,
    });
  },
};
