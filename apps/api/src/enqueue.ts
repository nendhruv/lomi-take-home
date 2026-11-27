import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { EXTRACT_JOB_OPTIONS, EXTRACTION_QUEUE, extractJobId, type ExtractJobData } from "@lomi/core";

export type Enqueue = (versionId: string) => Promise<void>;

/**
 * Best-effort enqueue for the request path. The version row is already committed as `queued`
 * in Postgres, which is the durable record; if Redis is slow or down we must not hang the
 * upload, so we fail fast and let the worker's sweeper enqueue it within one sweep interval.
 */
export function createEnqueue(redisUrl: string, log: (m: string) => void = console.warn) {
  // No offline queue: commands fail immediately while disconnected instead of piling up.
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false, family: 0 });
  connection.on("error", () => {}); // reconnects on its own; failures surface per enqueue
  const queue = new Queue<ExtractJobData>(EXTRACTION_QUEUE, { connection });

  const enqueue: Enqueue = async (versionId) => {
    try {
      await Promise.race([
        queue.add("extract", { versionId }, { ...EXTRACT_JOB_OPTIONS, jobId: extractJobId(versionId) }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("enqueue timed out")), 1_000)),
      ]);
    } catch (err) {
      log(`enqueue of ${versionId} deferred to sweeper: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const close = async () => {
    await queue.close();
    connection.disconnect();
  };
  return { enqueue, close };
}
