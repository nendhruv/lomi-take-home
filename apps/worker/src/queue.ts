import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { EXTRACT_JOB_OPTIONS, EXTRACTION_QUEUE, extractJobId, type ExtractJobData } from "@lomi/core";

export function createExtractionQueue(connection: Redis) {
  return new Queue<ExtractJobData>(EXTRACTION_QUEUE, { connection });
}

export async function enqueueExtraction(queue: Queue<ExtractJobData>, versionId: string): Promise<void> {
  await queue.add("extract", { versionId }, { ...EXTRACT_JOB_OPTIONS, jobId: extractJobId(versionId) });
}
