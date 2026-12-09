/**
 * Intent: cleanup is scored with the app's own deadline, so a reply that arrives after it is never
 * scored, for that row or a later one.
 */
import { AppleLLM } from '@/lib/appleLLM';

const mockSent: { op: string; requestId?: string }[] = [];
const mockAnswers: ((text: string) => void)[] = [];
const mockReplies: string[] = [];

jest.mock('expo', () => {
  const actual = jest.requireActual('expo');
  const engine = {
    request: (op: string, args: { requestId?: string }) => {
      mockSent.push({ op, requestId: args.requestId });
      if (op !== 'generate') return Promise.resolve({});
      return new Promise((resolve) => mockAnswers.push((text) => resolve({ text })));
    },
  };
  return {
    ...actual,
    requireNativeModule: (name: string) =>
      name === 'AppleLLM'
        ? jest.requireActual('../appleNative').appleNative(
            () => engine,
            (text: string) => mockReplies.push(text),
          )
        : actual.requireNativeModule(name),
  };
});

it('cancels at the deadline and drops the reply that arrives afterwards', async () => {
  // The app's cleanup deadline reaches its adapter as an aborted signal.
  const deadline = new AbortController();
  const late = AppleLLM.generateText(
    { instructions: 'Clean.', prompt: 'first' },
    { signal: deadline.signal },
  );
  deadline.abort();
  await expect(late).rejects.toMatchObject({ name: 'AbortError' });

  const next = AppleLLM.generateText({ instructions: 'Clean.', prompt: 'second' });
  mockAnswers[0]('First.');
  mockAnswers[1]('Second.');
  await next;

  expect(mockSent.map((m) => m.op)).toEqual(['generate', 'cancel', 'generate']);
  expect(mockSent[1].requestId).toBe(mockSent[0].requestId);
  expect(mockReplies).toEqual(['Second.']);
});
