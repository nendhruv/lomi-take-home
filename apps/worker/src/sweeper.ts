import type { PrismaClient } from "@lomi/db";
import { MAX_EXTRACTION_ATTEMPTS } from "@lomi/core";

export interface SweepDeps {
  prisma: PrismaClient;
  enqueue: (versionId: string) => Promise<void>;
  maxAttempts?: number;
  /** Don't re-enqueue rows younger than this; the api enqueues those itself right after commit. */
  queuedGraceMs?: number;
  log?: (msg: string) => void;
}

export interface SweepResult {
  recovered: string[];
  failed: string[];
  enqueued: string[];
}

/**
 * Rebuilds Redis's view of the work from Postgres. Runs on worker boot and periodically.
 * This is what makes a killed worker, a restarted stack, or a Redis FLUSHALL non-events:
 *  - `extracting` with an expired lease → its worker died: back to `queued` (or `failed` if out of attempts)
 *  - `queued` → (re-)enqueue; BullMQ ignores a job id that already exists, so this is idempotent.
 */
export async function sweep(deps: SweepDeps): Promise<SweepResult> {
  const { prisma } = deps;
  const maxAttempts = deps.maxAttempts ?? MAX_EXTRACTION_ATTEMPTS;
  const log = deps.log ?? (() => {});
  const now = new Date();
  const result: SweepResult = { recovered: [], failed: [], enqueued: [] };

  const stale = await prisma.documentVersion.findMany({
    where: { status: "extracting", leaseExpiresAt: { lt: now } },
    select: { id: true, attempts: true },
  });
  for (const v of stale) {
    const exhausted = v.attempts >= maxAttempts;
    const updated = await prisma.documentVersion.updateMany({
      where: { id: v.id, status: "extracting", attempts: v.attempts, leaseExpiresAt: { lt: now } },
      data: exhausted
        ? { status: "failed", leaseExpiresAt: null, lastError: `Extraction was interrupted ${v.attempts} times; giving up. Retry manually.` }
        : { status: "queued", leaseExpiresAt: null, lastError: "Previous attempt was interrupted (worker stopped); retrying." },
    });
    if (updated.count === 1) {
      (exhausted ? result.failed : result.recovered).push(v.id);
      // The dead attempt couldn't close its own run log (e.g. Postgres was down); close it here.
      await prisma.extractionRun.updateMany({
        where: { versionId: v.id, attempt: v.attempts, outcome: "running" },
        data: { outcome: "failed", error: "Interrupted: the worker stopped before this attempt finished.", finishedAt: now },
      });
    }
  }

  const queued = await prisma.documentVersion.findMany({
    where: { status: "queued", updatedAt: { lt: new Date(now.getTime() - (deps.queuedGraceMs ?? 5_000)) } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  for (const v of [...queued.map((q) => q.id), ...result.recovered]) {
    await deps.enqueue(v);
    result.enqueued.push(v);
  }

  if (result.recovered.length || result.failed.length || result.enqueued.length) {
    log(`sweep: recovered=${result.recovered.length} failed=${result.failed.length} enqueued=${result.enqueued.length}`);
  }
  return result;
}
