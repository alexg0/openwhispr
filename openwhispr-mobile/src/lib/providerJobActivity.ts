// A startup hydration rerun must not recover work still running in this JS process.
const activeJobs = new Map<string, number>();

export function isProviderJobActive(jobId: string): boolean {
  return activeJobs.has(jobId);
}

export async function withActiveProviderJob<T>(
  jobId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (jobId) activeJobs.set(jobId, (activeJobs.get(jobId) ?? 0) + 1);
  try {
    return await run();
  } finally {
    if (jobId) {
      const remaining = (activeJobs.get(jobId) ?? 1) - 1;
      if (remaining) activeJobs.set(jobId, remaining);
      else activeJobs.delete(jobId);
    }
  }
}
