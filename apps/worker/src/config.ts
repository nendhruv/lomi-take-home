import path from "node:path";
import { config as loadEnv } from "dotenv";

loadEnv({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });

export const config = {
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-haiku-5-5",
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4),
  // A crashed worker is detected after at most one lease; the heartbeat renews it every lease/4.
  leaseMs: Number(process.env.EXTRACTION_LEASE_MS ?? 20_000),
  sweepIntervalMs: Number(process.env.SWEEP_INTERVAL_MS ?? 10_000),
};
