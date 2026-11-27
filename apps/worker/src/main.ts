import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { EXTRACTION_QUEUE, type ExtractJobData } from "@lomi/core";
import { createPrismaClient } from "@lomi/db";
import { config } from "./config.js";
import { AnthropicExtractor } from "./llm.js";
import { processVersion } from "./process.js";
import { createExtractionQueue, enqueueExtraction } from "./queue.js";
import { sweep } from "./sweeper.js";

const log = (msg: string) => console.log(`[worker] ${new Date().toISOString()} ${msg}`);

const prisma = createPrismaClient(config.databaseUrl);
const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null, family: 0 }); // family 0: resolve IPv6 too (Railway private network)
const queue = createExtractionQueue(connection);
const extractor = new AnthropicExtractor(config.anthropicApiKey, config.anthropicModel);
if (!config.anthropicApiKey) log("WARNING: ANTHROPIC_API_KEY is not set; extractions will fail (visibly) until it is.");

const worker = new Worker<ExtractJobData>(
  EXTRACTION_QUEUE,
  async (job) => processVersion({ prisma, extractor, leaseMs: config.leaseMs, heartbeatMs: config.leaseMs / 4, log }, job.data.versionId),
  {
    connection,
    concurrency: config.concurrency,
    // Align BullMQ's own crash detection with our Postgres lease: a job held by a dead worker
    // is released after ~lockDuration, so the sweeper's re-enqueue isn't blocked for long.
    lockDuration: config.leaseMs,
    stalledInterval: config.leaseMs / 2,
  },
);
worker.on("error", (err) => log(`queue error: ${err.message}`));

let sweeping = false;
async function runSweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    await sweep({ prisma, enqueue: (id) => enqueueExtraction(queue, id), queuedGraceMs: 0, log });
  } catch (err) {
    // Redis or Postgres briefly unavailable: try again next tick, never crash the worker for it.
    log(`sweep failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    sweeping = false;
  }
}

await runSweep();
const timer = setInterval(() => void runSweep(), config.sweepIntervalMs);
log(`started (model=${config.anthropicModel}, concurrency=${config.concurrency})`);

async function shutdown(signal: string) {
  log(`${signal} received, shutting down`);
  clearInterval(timer);
  // Lets in-flight jobs finish; anything cut off is recovered via its lease by the next sweep.
  await worker.close();
  await queue.close();
  await connection.quit();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
