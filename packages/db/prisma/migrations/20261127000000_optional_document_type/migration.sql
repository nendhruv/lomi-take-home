-- CreateEnum
CREATE TYPE "TypeSource" AS ENUM ('user', 'llm');

-- CreateEnum
CREATE TYPE "RunKind" AS ENUM ('classify', 'extract');

-- DropIndex
DROP INDEX "ExtractionRun_versionId_attempt_key";

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "typeSource" "TypeSource",
ALTER COLUMN "type" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ExtractionRun" ADD COLUMN     "kind" "RunKind" NOT NULL DEFAULT 'extract';

-- CreateIndex
CREATE UNIQUE INDEX "ExtractionRun_versionId_attempt_kind_key" ON "ExtractionRun"("versionId", "attempt", "kind");


-- Backfill: every existing document had its type chosen at upload.
UPDATE "Document" SET "typeSource" = 'user' WHERE "type" IS NOT NULL;
