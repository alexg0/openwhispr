import { isProviderJobActive, withActiveProviderJob } from '../providerJobActivity';

it('keeps a take active until its original and concurrent Retry both finish', async () => {
  let finishOriginal!: () => void;
  let finishRetry!: () => void;
  const original = withActiveProviderJob(
    '1731000000000-recording',
    () =>
      new Promise<void>((resolve) => {
        finishOriginal = resolve;
      }),
  );
  const retry = withActiveProviderJob(
    '1731000000000-recording',
    () =>
      new Promise<void>((resolve) => {
        finishRetry = resolve;
      }),
  );
  expect(isProviderJobActive('1731000000000-recording')).toBe(true);
  finishRetry();
  await retry;
  expect(isProviderJobActive('1731000000000-recording')).toBe(true);
  finishOriginal();
  await original;
  expect(isProviderJobActive('1731000000000-recording')).toBe(false);
});
