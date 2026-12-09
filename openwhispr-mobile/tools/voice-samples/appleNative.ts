import type { Engine } from './engine';

// Stands in for the native module under the app's own AppleLLM adapter, so the app's deadline and
// cancel still apply. The reply to a cancelled request is dropped: it can arrive during a later row.
export function appleNative(
  engine: () => Pick<Engine, 'request'>,
  onReply: (text: string) => void,
) {
  const cancelled = new Set<string>();
  return {
    getAvailability: () => engine().request('availability'),
    countTokens: (request: object) => engine().request('countTokens', { ...request }),
    detectLanguages: (text: string) => engine().request('detectLanguages', { prompt: text }),
    generateText: async (request: { requestId?: string }) => {
      const id = request.requestId ?? '';
      try {
        const reply = await engine().request<{ text: string }>('generate', { ...request });
        if (!cancelled.has(id)) onReply(reply.text.trim());
        return reply;
      } finally {
        cancelled.delete(id);
      }
    },
    cancelGeneration: (requestId: string) => {
      cancelled.add(requestId);
      engine()
        .request('cancel', { requestId })
        .catch(() => undefined);
    },
  };
}
