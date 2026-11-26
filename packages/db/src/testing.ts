/** Test-only helpers shared by api and worker integration tests. Not used at runtime. */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { config } from "dotenv";
import { createPrismaClient } from "./index.js";
import type { PrismaClient } from "./generated/prisma/client.js";

config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });

const base = new URL(process.env.DATABASE_URL ?? "postgresql://lomi:lomi@localhost:55432/lomi");
/** One database per package (turbo runs package test suites in parallel). */
const testDbName = `lomi_test_${path.basename(process.cwd()).replace(/[^a-z0-9]/gi, "_")}`;
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? Object.assign(new URL(base.toString()), { pathname: `/${testDbName}` }).toString();
/** Redis db 1 so tests never touch the dev stack's queue. */
export const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL ?? `${(process.env.REDIS_URL ?? "redis://localhost:6379").replace(/\/\d+$/, "")}/1`;

/** Vitest globalSetup: create the test database if needed and apply migrations. */
export async function setupTestDatabase() {
  const admin = createPrismaClient(base.toString());
  const dbName = new URL(TEST_DATABASE_URL).pathname.slice(1);
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
  } catch (err) {
    if (!String(err).includes("already exists")) throw err;
  } finally {
    await admin.$disconnect();
  }
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}

export function testPrisma(): PrismaClient {
  return createPrismaClient(TEST_DATABASE_URL);
}

export async function resetDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(`TRUNCATE "Review", "ExtractedValue", "ExtractionRun", "DocumentVersion", "Document" CASCADE`);
}
