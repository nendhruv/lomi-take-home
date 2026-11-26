/** Queue identity shared by the api (producer) and worker (consumer + sweeper). No I/O here. */
export const EXTRACTION_QUEUE = "extraction";

export interface ExtractJobData {
  versionId: string;
}

/**
 * One BullMQ job id per version. Re-adding a job that already exists is a no-op in BullMQ,
 * so the api, the retry endpoint and the sweeper can all enqueue freely without duplicates.
 */
export function extractJobId(versionId: string): string {
  return `extract-${versionId}`;
}

/** Max claimed attempts per version (counted in Postgres) before it is marked failed. */
export const MAX_EXTRACTION_ATTEMPTS = 3;

/**
 * BullMQ job options. Postgres `attempts` is the authority on how many tries a version gets;
 * BullMQ's own attempts only drive backoff between transient failures, so it is set higher.
 * Finished jobs are removed: their outcome lives in Postgres, and removal lets the same
 * jobId be re-added later (manual retry, recovery after a flush).
 */
export const EXTRACT_JOB_OPTIONS = {
  attempts: MAX_EXTRACTION_ATTEMPTS + 2,
  backoff: { type: "exponential", delay: 2_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;
