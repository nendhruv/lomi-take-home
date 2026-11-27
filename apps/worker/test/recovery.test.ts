import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { createDocument, type PrismaClient } from "@lomi/db";
import { extractJobId } from "@lomi/core";
import { createExtractionQueue, enqueueExtraction } from "../src/queue.js";
import { processVersion } from "../src/process.js";
import { sweep } from "../src/sweeper.js";
import { TEST_REDIS_URL } from "@lomi/db/testing";
import { FakeExtractor, pdf, resetDb, testPrisma } from "./helpers.js";

const prisma: PrismaClient = testPrisma();
const redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
const queue = createExtractionQueue(redis);
const enqueue = (id: string) => enqueueExtraction(queue, id);

const newInvoice = () =>
  createDocument(prisma, { type: "invoice", title: "Invoice", fileName: "invoice-001.pdf", pdf: pdf("invoice-001.pdf") });

beforeAll(async () => {
  await redis.flushdb();
});
beforeEach(async () => {
  await resetDb(prisma);
  await redis.flushdb();
});
afterAll(async () => {
  await queue.close();
  await redis.quit();
  await prisma.$disconnect();
});

describe("sweeper (Postgres → Redis reconciliation)", () => {
  it("after a Redis flush, re-enqueues every queued version exactly once", async () => {
    const a = await newInvoice();
    const b = await newInvoice();
    await enqueue(a.version.id);
    await redis.flushdb(); // FLUSHALL equivalent for this test db: the job is gone

    await sweep({ prisma, enqueue, queuedGraceMs: 0 });
    await sweep({ prisma, enqueue, queuedGraceMs: 0 }); // second sweep must not duplicate

    const jobs = await queue.getJobs(["waiting", "delayed", "active", "prioritized"]);
    expect(jobs.map((j) => j.id).sort()).toEqual([extractJobId(a.version.id), extractJobId(b.version.id)].sort());
  });

  it("recovers a version whose worker died mid-extraction, and it then completes", async () => {
    const { version } = await newInvoice();
    // Worker claimed it and then died: status extracting, lease in the past.
    await prisma.documentVersion.update({
      where: { id: version.id },
      data: { status: "extracting", attempts: 1, leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    await prisma.extractionRun.create({ data: { versionId: version.id, attempt: 1, model: "m", prompt: "p" } }); // left "running"
    await redis.flushdb();

    const result = await sweep({ prisma, enqueue, queuedGraceMs: 0 });
    expect(result.recovered).toEqual([version.id]);
    expect(await queue.getJob(extractJobId(version.id))).toBeTruthy();
    const recovered = await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } });
    expect(recovered.status).toBe("queued");
    expect(recovered.lastError).toMatch(/interrupted/);
    // The dead attempt's run log is closed, not left "running" forever.
    expect(await prisma.extractionRun.findFirstOrThrow({ where: { versionId: version.id, attempt: 1 } })).toMatchObject({
      outcome: "failed",
      error: expect.stringMatching(/Interrupted/),
    });

    expect(await processVersion({ prisma, extractor: new FakeExtractor(), leaseMs: 30_000 }, version.id)).toBe("extracted");
  });

  it("does not touch a version whose worker is alive (lease not expired)", async () => {
    const { version } = await newInvoice();
    await prisma.documentVersion.update({
      where: { id: version.id },
      data: { status: "extracting", attempts: 1, leaseExpiresAt: new Date(Date.now() + 30_000) },
    });
    const result = await sweep({ prisma, enqueue, queuedGraceMs: 0 });
    expect(result).toEqual({ recovered: [], failed: [], enqueued: [] });
  });

  it("marks a version failed (visibly retryable) when interruptions exhausted its attempts", async () => {
    const { version } = await newInvoice();
    await prisma.documentVersion.update({
      where: { id: version.id },
      data: { status: "extracting", attempts: 3, leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    const result = await sweep({ prisma, enqueue, queuedGraceMs: 0 });
    expect(result.failed).toEqual([version.id]);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } })).status).toBe("failed");
  });

  it("never re-enqueues extracted, failed or superseded versions", async () => {
    const { version } = await newInvoice();
    await processVersion({ prisma, extractor: new FakeExtractor(), leaseMs: 30_000 }, version.id);
    const result = await sweep({ prisma, enqueue, queuedGraceMs: 0 });
    expect(result.enqueued).toEqual([]);
  });
});
