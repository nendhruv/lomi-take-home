/**
 * Seeds version 1 of each fixture document. Idempotent: running it again changes nothing.
 * Seeded versions are left `queued`; the worker's sweeper picks them up and extracts them.
 */
import { config as loadEnv } from "dotenv";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createDocument, createPrismaClient } from "./index.js";

loadEnv({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });

interface ManifestEntry {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
}

const fixturesDir = path.resolve(process.env.FIXTURES_DIR ?? path.join(import.meta.dirname, "../../../fixtures"));

async function main() {
  const prisma = createPrismaClient();
  const manifest = JSON.parse(await readFile(path.join(fixturesDir, "documents.json"), "utf8")) as ManifestEntry[];

  for (const doc of manifest) {
    const v1 = doc.versions.find((v) => v.version === 1);
    if (!v1) continue;
    const existing = await prisma.document.findUnique({ where: { id: doc.id } });
    if (existing) {
      console.log(`seed: ${doc.id} already present, skipping`);
      continue;
    }
    const pdf = await readFile(path.join(fixturesDir, v1.file));
    await createDocument(prisma, { id: doc.id, type: doc.type, title: doc.title, fileName: path.basename(v1.file), pdf });
    console.log(`seed: created ${doc.id} v1`);
  }
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
