import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { AppGroupStorage } from '../../modules/app-group-storage/src';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { AudioTools } from '../../modules/audio-tools/src';
import {
  isOggOpus,
  isLocalModelMissingError,
} from '../services/transcription/TranscriptionService';
import { createTranscriptId, useTranscriptStore } from '../store/useTranscriptStore';
import {
  getPickedLocalModel,
  snapshotTextInference,
  snapshotTranscriptionJob,
} from '../lib/inferenceRouting';
import { encodeNativeUploadContext, decodeNativeTakeContext } from '../lib/nativeKeyboardContext';
import { processNativeAppTake } from '../lib/processNativeAppTake';
import { retryNativeKeyboardTake } from '../lib/retryNativeKeyboardTake';
import { withActiveProviderJob } from '../lib/providerJobActivity';
import { erasePendingVerifiedAudio } from '../lib/erasePendingVerifiedAudio';
import { captureDictationContext } from '../lib/productEvents';
import { useConfigStore } from '../store/useConfigStore';
import { useAuthStore } from '../store/useAuthStore';
import { useProcessingModeStore } from '../store/useProcessingModeStore';
import { transcribeAndCleanup } from '../lib/transcribeAndCleanup';
import { getUploadAndMeetingLanguage } from '../lib/transcriptionLanguage';
import { toFriendlyTranscriptionErrorMessage } from '../lib/transcriptionErrors';
import { isNoSpeechError } from '../lib/permissions';
import { deleteManagedTranscriptAudio, retainTranscriptAudio } from '../lib/transcriptAudio';
import { isUsageLimitError, type UsageLimitError } from '../lib/usageLimitError';
import { randomUUID } from '../lib/uuid';
import { MAX_FILE_SIZE } from '../config/constants';
import type { TranscriptionProvider } from '../types';

export interface UseFileUploadOptions {
  onComplete?: (text: string, result?: { nativeCopied: boolean }) => void;
  onError?: (error: Error) => void;
  // Private mode but the on-device model is unavailable. We never upload
  // silently — the caller prompts, and may invoke retryWithCloud to transcribe
  // the picked file in the cloud instead.
  onLocalModelMissing?: (retryWithCloud: () => void) => void;
  // Cloud quota is exhausted. The caller can present billing, refresh backend
  // usage, then invoke retryWithCloud only if quota/subscription now permits it.
  onUsageLimitReached?: (
    error: UsageLimitError,
    retryWithCloud: () => Promise<void>,
  ) => void | Promise<void>;
}

const MAX_FILE_SIZE_MB = Math.round(MAX_FILE_SIZE / (1024 * 1024));

// OpenAI-compatible transcription endpoints pick the decoder from the file
// extension. A file the provider rejects would become a failed row whose retry
// (pinned to the same provider) can never succeed, so it is refused up front.
const PROVIDER_AUDIO_EXTENSIONS = new Set([
  'flac',
  'mp3',
  'mp4',
  'mpeg',
  'mpga',
  'm4a',
  'ogg',
  'wav',
  'webm',
]);

async function assertProviderAcceptsFile(
  file: DocumentPicker.DocumentPickerAsset,
  extension: string | undefined,
): Promise<void> {
  if (!extension || !PROVIDER_AUDIO_EXTENSIONS.has(extension)) {
    throw new Error(
      'Your provider accepts FLAC, MP3, MP4, M4A, OGG, WAV, or WEBM audio. Choose a file in one of those formats.',
    );
  }
  // The picker does not always report a size; the provider's limit is hard.
  const size =
    file.size ??
    (await FileSystem.getInfoAsync(file.uri)
      .then((info) => (info.exists ? info.size : undefined))
      .catch(() => undefined));
  if (size !== undefined && size > MAX_FILE_SIZE) {
    throw new Error(
      `Your provider accepts audio files up to ${MAX_FILE_SIZE_MB} MB. Choose a smaller file.`,
    );
  }
}

const NATIVE_AUDIO_ERROR_CODES = new Set([
  'AUDIO_DISK_FULL_ERROR',
  'AUDIO_UNSUPPORTED_OGG_CODEC',
  'AUDIO_TRANSCODE_ERROR',
  'AUDIO_CHUNK_ERROR',
]);

// The native module rejects unreadable/unsupported audio or out-of-space writes with these codes;
// reuse the canonical user-facing mapping instead of exposing raw native errors.
const toFriendlyUploadError = (error: unknown): Error => {
  const code = (error as { code?: string })?.code;
  if (code && NATIVE_AUDIO_ERROR_CODES.has(code)) {
    return new Error(toFriendlyTranscriptionErrorMessage(error));
  }
  return error instanceof Error ? error : new Error(String(error));
};

const isNonRetryableLocalAudioError = (error: unknown): boolean => {
  const code = (error as { code?: string } | null | undefined)?.code;
  return (
    code === 'AUDIO_TRANSCODE_ERROR' ||
    code === 'AUDIO_UNSUPPORTED_OGG_CODEC' ||
    code === 'AUDIO_CHUNK_ERROR' ||
    code === 'EMPTY_AUDIO'
  );
};

export function useFileUpload(options: UseFileUploadOptions = {}) {
  const [isProcessing, setIsProcessing] = useState(false);
  const [currentText, setCurrentText] = useState('');
  const currentTake = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const addTranscript = useTranscriptStore((state) => state.addTranscript);
  const addFailedTranscript = useTranscriptStore((state) => state.addFailedTranscript);

  const pickAndTranscribeFile = async () => {
    try {
      const allowedMimeTypes = new Set([
        'audio/wav',
        'audio/x-wav',
        'audio/wave',
        'audio/mpeg',
        'audio/mp3',
        'audio/mp4',
        'audio/m4a',
        'audio/aac',
        'audio/ogg',
        'audio/x-ogg',
        'audio/oga',
        'application/ogg',
        'audio/opus',
        'audio/x-opus',
        'audio/webm',
      ]);
      const allowedExtensions = new Set(['wav', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'webm']);

      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });

      if (result.canceled) {
        return;
      }

      let jobRoute = snapshotTranscriptionJob('upload');
      const transcriptionProvider = jobRoute.provider;
      const file = result.assets[0];

      const extension = file.name?.includes('.')
        ? file.name.split('.').pop()?.toLowerCase()
        : undefined;
      const normalizedMime = file.mimeType?.split(';')[0]?.trim().toLowerCase();
      const isMimeAllowed = normalizedMime ? allowedMimeTypes.has(normalizedMime) : false;
      const isExtensionAllowed = extension ? allowedExtensions.has(extension) : false;

      if (!isMimeAllowed && !isExtensionAllowed) {
        throw new Error(
          'Unsupported file type. Please select a WAV, MP3, M4A, AAC, OGG/Opus, or WEBM audio file.',
        );
      }

      if (!file.uri) {
        throw new Error('No file selected');
      }

      if (file.size && file.size > MAX_FILE_SIZE) {
        throw new Error(
          `File is too large. Please select an audio file under ${MAX_FILE_SIZE_MB}MB.`,
        );
      }

      if (transcriptionProvider === 'byok') {
        await assertProviderAcceptsFile(file, extension);
      }

      // On-device Opus decoding requires native AudioTools (iOS Ogg-Opus decoder);
      // platforms without it route Opus uploads through OpenWhispr Cloud instead.
      if (
        transcriptionProvider === 'local' &&
        !AudioTools.isAvailable() &&
        isOggOpus(file.name, file.mimeType, file.uri)
      ) {
        throw new Error(
          "Opus audio can't be transcribed on this device yet. Set Uploads to OpenWhispr Cloud in Account → AI Models, then try again.",
        );
      }

      setCurrentText('');
      const transcriptId = createTranscriptId();
      if (Platform.OS === 'ios') {
        const captured = captureDictationContext();
        const raw = encodeNativeUploadContext({
          route: jobRoute,
          language: getUploadAndMeetingLanguage() ?? null,
          localModel: getPickedLocalModel('upload') ?? null,
          cleanupEnabled: useConfigStore.getState().config?.cleanupEnabled ?? true,
          usageIdentity: captured.identity && {
            userId: captured.identity.userId,
            isAnonymous: captured.identity.isAnonymous,
          },
        });
        const context = decodeNativeTakeContext(raw);
        const authority = AppGroupStorage.takeAuthority;
        authority.createFileTake(transcriptId, raw);
        currentTake.current = transcriptId;
        const mayWrite = () => {
          const auth = useAuthStore.getState();
          if (
            !auth.isInitialized ||
            context.usageIdentity?.userId !== auth.user?.id ||
            context.usageIdentity?.isAnonymous !== auth.user?.isAnonymous ||
            (context.route.provider !== 'local' &&
              useProcessingModeStore.getState().activeMode === 'private')
          )
            return false;
          try {
            return !!authority.readContext(transcriptId);
          } catch {
            return false;
          }
        };
        // A file no retry can read (corrupt, wrong codec, empty) leaves no failed History row:
        // the take and its retained audio are released instead.
        let unreadable = false;
        const process = async (request: import('../types').TranscriptionRequest) => {
          const temporary: string[] = [];
          try {
            let audioUri = request.audioUri;
            let fileName = request.fileName;
            let mimeType = request.mimeType;
            if (request.provider === 'local' && AudioTools.isAvailable()) {
              const { LocalTranscriptionService } =
                require('../services/transcription/LocalTranscriptionService') as typeof import('../services/transcription/LocalTranscriptionService');
              if (
                !LocalTranscriptionService.isAvailable() ||
                !(await LocalTranscriptionService.isReadyForLanguage(
                  request.localModel ?? undefined,
                ))
              ) {
                throw new Error(
                  'Local speech model is not available. Please download it first from Settings.',
                );
              }
              const converted = await AudioTools.transcodeToWav(audioUri);
              temporary.push(converted.uri);
              if (!Number.isFinite(converted.durationMs) || converted.durationMs <= 0) {
                throw Object.assign(
                  new Error("This audio file doesn't contain any playable audio."),
                  { code: 'EMPTY_AUDIO' },
                );
              }
              audioUri = converted.uri;
              fileName = fileName
                ? fileName.includes('.')
                  ? fileName.replace(/\.[^.]*$/, '.wav')
                  : `${fileName}.wav`
                : 'upload.wav';
              mimeType = 'audio/wav';
            }
            return await transcribeAndCleanup(
              { ...request, audioUri, fileName, mimeType },
              {
                onRawTranscript: (text) => {
                  if (mounted.current && currentTake.current === transcriptId && mayWrite())
                    setCurrentText(text);
                },
                shouldCancel: () => !mayWrite(),
              },
            );
          } catch (error) {
            if (request.provider === 'local' && isNonRetryableLocalAudioError(error)) {
              unreadable = true;
            }
            throw error;
          } finally {
            await AudioTools.cleanup(temporary);
          }
        };
        const retryWithCloud = async () => {
          if (mounted.current && currentTake.current === transcriptId) setIsProcessing(true);
          try {
            await withActiveProviderJob(transcriptId, async () => {
              const row = useTranscriptStore
                .getState()
                .transcripts.find((item) => item.id === transcriptId);
              if (!row) throw new Error('The selected file is unavailable for Retry.');
              const auth = useAuthStore.getState();
              const cloudFallback =
                context.route.provider === 'local'
                  ? {
                      ...context,
                      route: { provider: 'cloud' as const, ...snapshotTextInference('cloud') },
                      cloudFallbackConsent: true,
                    }
                  : undefined;
              const result = await retryNativeKeyboardTake({
                row,
                authority,
                decodeContext: decodeNativeTakeContext,
                identity: auth.user
                  ? { userId: auth.user.id, isAnonymous: auth.user.isAnonymous }
                  : null,
                initialized: auth.isInitialized,
                localOnlyMode: useProcessingModeStore.getState().activeMode === 'private',
                cloudFallback,
                process,
                saveWinner: (id) => useTranscriptStore.getState().saveTakeWinner(id),
              });
              if (result === 'silent') throw new Error('No speech detected.');
            });
          } finally {
            if (mounted.current && currentTake.current === transcriptId) setIsProcessing(false);
          }
        };
        setIsProcessing(true);
        try {
          const outcome = await withActiveProviderJob(transcriptId, () =>
            processNativeAppTake({
              id: transcriptId,
              context,
              fileUri: file.uri,
              fileName: file.name,
              mimeType: file.mimeType,
              authority,
              analyze: async () => null,
              process,
              saveWinner: (id) => useTranscriptStore.getState().saveTakeWinner(id),
              onFailed: async (row, guard) => {
                if (!unreadable) await addFailedTranscript(row, { mayWrite: guard });
              },
              isCurrent: () =>
                mounted.current && currentTake.current === transcriptId && mayWrite(),
              mayWrite,
              delivery: 'copy',
              insert: () => undefined,
            }),
          );
          if (outcome === 'silent') throw new Error('No speech detected.');
          if (
            outcome === 'delivered' &&
            mayWrite() &&
            mounted.current &&
            currentTake.current === transcriptId
          ) {
            const winner = authority.readWinner(transcriptId);
            const row = winner?.payload ? (JSON.parse(winner.payload) as { text?: unknown }) : null;
            if (typeof row?.text === 'string') {
              setCurrentText(row.text);
              options.onComplete?.(row.text, { nativeCopied: true });
            }
          }
        } catch (error) {
          if (unreadable) {
            try {
              authority.cancel(transcriptId);
              await erasePendingVerifiedAudio();
            } catch (cleanupError) {
              if (__DEV__)
                console.warn('[upload] could not release unreadable audio:', cleanupError);
            }
            throw toFriendlyUploadError(error);
          }
          if (
            context.route.provider === 'local' &&
            isLocalModelMissingError(error) &&
            options.onLocalModelMissing
          ) {
            options.onLocalModelMissing(() => {
              void retryWithCloud().catch((retryError) =>
                options.onError?.(toFriendlyUploadError(retryError)),
              );
            });
            return;
          }
          if (isUsageLimitError(error) && options.onUsageLimitReached) {
            await options.onUsageLimitReached(error, retryWithCloud);
            return;
          }
          throw error;
        }
        return;
      }
      const clientTranscriptionId = `file-${randomUUID()}`;
      const retainedAudioUrl = await retainTranscriptAudio(file.uri, {
        transcriptId,
        audioFileName: file.name,
        audioMimeType: file.mimeType,
      });

      const addFailedUpload = async (provider: TranscriptionProvider, error: unknown) => {
        if (
          isNoSpeechError(error) ||
          (provider === 'local' && isNonRetryableLocalAudioError(error))
        ) {
          await deleteManagedTranscriptAudio(retainedAudioUrl);
          return;
        }
        try {
          await addFailedTranscript({
            id: transcriptId,
            audioUrl: retainedAudioUrl,
            audioFileName: file.name,
            audioMimeType: file.mimeType,
            provider,
            inferenceRoute: provider === 'byok' ? jobRoute.inferenceRoute : undefined,
            cleanupRoute: jobRoute.cleanupRoute,
            cleanupUnavailable: jobRoute.cleanupUnavailable,
            requestContext: 'file',
            jobId: transcriptId,
            clientTranscriptionId,
            errorMessage: toFriendlyTranscriptionErrorMessage(error),
          });
        } catch (failedRowError) {
          if (__DEV__) {
            console.warn('[upload] Failed to save retryable failed transcript:', failedRowError);
          }
        }
      };

      // whisper.rn only reads 16kHz mono WAV, so compressed uploads must be
      // transcoded before local transcription. Cloud sends the original file.
      const runTranscription = async (provider: TranscriptionProvider) => {
        let audioUri = retainedAudioUrl;
        let uploadFileName = file.name;
        let uploadMimeType = file.mimeType;
        const tempUris: string[] = [];
        try {
          if (provider === 'local' && AudioTools.isAvailable()) {
            const { LocalTranscriptionService } =
              require('../services/transcription/LocalTranscriptionService') as typeof import('../services/transcription/LocalTranscriptionService');
            const pickedModel = getPickedLocalModel('upload');
            if (
              !LocalTranscriptionService.isAvailable() ||
              !(await LocalTranscriptionService.isReadyForLanguage(pickedModel))
            ) {
              throw new Error(
                'Local speech model is not available. Please download it first from Settings.',
              );
            }

            const transcoded = await AudioTools.transcodeToWav(retainedAudioUrl);
            tempUris.push(transcoded.uri);
            if (!Number.isFinite(transcoded.durationMs) || transcoded.durationMs <= 0) {
              throw Object.assign(
                new Error("This audio file doesn't contain any playable audio."),
                {
                  code: 'EMPTY_AUDIO',
                },
              );
            }
            audioUri = transcoded.uri;
            uploadFileName = file.name
              ? file.name.includes('.')
                ? file.name.replace(/\.[^.]*$/, '.wav')
                : `${file.name}.wav`
              : 'upload.wav';
            uploadMimeType = 'audio/wav';
          }

          const processedResult = await transcribeAndCleanup(
            {
              ...jobRoute,
              audioUri,
              provider,
              inferenceRoute: provider === 'byok' ? jobRoute.inferenceRoute : undefined,
              cleanupRoute: jobRoute.cleanupRoute,
              cleanupUnavailable: jobRoute.cleanupUnavailable,
              fileName: uploadFileName,
              mimeType: uploadMimeType,
              language: getUploadAndMeetingLanguage(),
              requestContext: 'file',
              purpose: 'upload',
              jobId: transcriptId,
              clientTranscriptionId,
            },
            {
              onRawTranscript: (text) => setCurrentText(text),
            },
          );
          const finalText = processedResult.text;

          await addTranscript({
            id: transcriptId,
            text: finalText,
            originalText: processedResult.originalText,
            run: processedResult.transcription.run,
            audioUrl: retainedAudioUrl,
            audioFileName: file.name,
            audioMimeType: file.mimeType,
            duration: processedResult.transcription.duration,
            provider: processedResult.transcription.provider,
            inferenceRoute: processedResult.transcription.inferenceRoute,
            cleanupRoute: processedResult.transcription.cleanupRoute,
            cleanupUnavailable: processedResult.transcription.cleanupUnavailable,
            cleanupWarning: processedResult.transcription.cleanupWarning,
            requestContext: 'file',
            jobId: transcriptId,
            clientTranscriptionId,
          });

          setCurrentText(finalText);
          options.onComplete?.(finalText);
        } finally {
          await AudioTools.cleanup(tempUris);
        }
      };

      const retryWithCloud = async () => {
        setIsProcessing(true);
        try {
          jobRoute = { provider: 'cloud', ...snapshotTextInference('cloud') };
          await runTranscription('cloud');
        } catch (retryError) {
          if (isUsageLimitError(retryError) && options.onUsageLimitReached) {
            await options.onUsageLimitReached(retryError, retryWithCloud);
            return;
          }
          addFailedUpload('cloud', retryError).catch(() => undefined);
          options.onError?.(toFriendlyUploadError(retryError));
        } finally {
          setIsProcessing(false);
        }
      };

      setIsProcessing(true);
      try {
        await runTranscription(transcriptionProvider);
      } catch (error) {
        // Private mode with no on-device model. Don't upload silently — let the
        // caller prompt, then transcribe the picked file in the cloud if approved.
        if (
          transcriptionProvider === 'local' &&
          isLocalModelMissingError(error) &&
          options.onLocalModelMissing
        ) {
          await addFailedUpload(transcriptionProvider, error);
          options.onLocalModelMissing(retryWithCloud);
          return;
        }
        // Cloud quota exhausted. Persist the retryable upload, then let the
        // caller present billing and re-run the cloud transcription if approved.
        if (isUsageLimitError(error) && options.onUsageLimitReached) {
          await addFailedUpload(transcriptionProvider, error);
          await options.onUsageLimitReached(error, retryWithCloud);
          return;
        }
        await addFailedUpload(transcriptionProvider, error);
        throw error;
      }
    } catch (error) {
      const friendly = toFriendlyUploadError(error);
      options.onError?.(friendly);
      throw friendly;
    } finally {
      setIsProcessing(false);
    }
  };

  return {
    isProcessing,
    currentText,
    pickAndTranscribeFile,
  };
}
