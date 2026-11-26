import { randomUUID } from "node:crypto";
import {
  confidentType,
  decideCarryOver,
  isDocumentType,
  MAX_EXTRACTION_ATTEMPTS,
  validateExtraction,
  type BaseValue,
  type FieldType,
  type ValueDraft,
} from "@lomi/core";
import type { Prisma, PrismaClient } from "@lomi/db";
import {
  LlmResponseError,
  PermanentExtractionError,
  renderClassificationPrompt,
  TransientExtractionError,
  TypeUndeterminedError,
  type ClassifierResult,
  type Extractor,
  type ExtractorResult,
} from "./llm.js";
import { parsePdfText, PdfParseError } from "@lomi/core/pdf";

export interface ProcessDeps {
  prisma: PrismaClient;
  extractor: Extractor;
  leaseMs: number;
  maxAttempts?: number;
  /** Lease renewal period while working. Defaults to a third of the lease. */
  heartbeatMs?: number;
  log?: (msg: string) => void;
}

export type ProcessOutcome =
  /** Values written, version extracted. */
  | "extracted"
  /** A newer version arrived mid-extraction; values were stored for history only. */
  | "superseded"
  /** Nothing to do: already done, superseded before starting, or claimed by another worker. */
  | "skipped"
  /** Permanent error or attempts exhausted: version is visibly `failed`. */
  | "failed";

const toJson = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Prisma.InputJsonValue;

/**
 * Runs one extraction attempt for a version. Safe to call any number of times, concurrently,
 * from any process: the claim is a single conditional UPDATE, and values are written in one
 * transaction guarded by the claimed attempt number plus UNIQUE(versionId, field).
 *
 * Throws TransientExtractionError when the attempt should be retried later (the version is
 * put back to `queued` first, so the retry survives even if Redis loses the job).
 */
export async function processVersion(deps: ProcessDeps, versionId: string): Promise<ProcessOutcome> {
  const { prisma, extractor } = deps;
  const maxAttempts = deps.maxAttempts ?? MAX_EXTRACTION_ATTEMPTS;
  const log = deps.log ?? (() => {});

  // 1. Claim. Only a queued version, or one whose previous worker's lease expired, can be claimed.
  const now = new Date();
  const claimed = await prisma.documentVersion.updateMany({
    where: {
      id: versionId,
      attempts: { lt: maxAttempts },
      OR: [{ status: "queued" }, { status: "extracting", leaseExpiresAt: { lt: now } }],
    },
    data: {
      status: "extracting",
      attempts: { increment: 1 },
      leaseExpiresAt: new Date(now.getTime() + deps.leaseMs),
      lastError: null,
    },
  });
  if (claimed.count === 0) {
    log(`version ${versionId}: not claimable (done, superseded, or owned by another worker)`);
    return "skipped";
  }

  const version = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
    include: { document: { select: { id: true, type: true } } },
  });
  const attempt = version.attempts;
  const owned = { id: versionId, attempts: attempt };

  // Keep the lease alive while we work, so a crash is detected within one lease period.
  const heartbeat = setInterval(() => {
    prisma.documentVersion
      .updateMany({
        where: { ...owned, status: "extracting" },
        data: { leaseExpiresAt: new Date(Date.now() + deps.leaseMs) },
      })
      .catch((err: unknown) => log(`version ${versionId}: heartbeat failed: ${String(err)}`));
  }, deps.heartbeatMs ?? Math.max(1_000, Math.floor(deps.leaseMs / 3)));

  let runId: string | null = null;
  try {
    // 2. Parse once per version and keep the text: validation and the review UI for this
    //    version always use exactly this text, even after newer versions exist.
    let text = version.parsedText;
    if (text === null) {
      text = await parsePdfText(version.pdf);
      await prisma.documentVersion.update({ where: { id: versionId }, data: { parsedText: text } });
    }

    // 3. Type: the uploader's choice is used as-is; only when none was given does the LLM detect it.
    let docType: string | null = version.document.type;
    if (docType === null) {
      runId = null;
      docType = await detectType(prisma, extractor, { versionId, documentId: version.document.id, attempt, text }, (id) => (runId = id));
      runId = null;
    }
    if (!isDocumentType(docType)) throw new PermanentExtractionError(`Unknown document type "${docType}".`);

    // 4. Extract, logging prompt + raw response per attempt.
    const run = await prisma.extractionRun.create({
      data: { versionId, attempt, kind: "extract", model: extractor.model, prompt: extractor.promptFor(docType, text) },
    });
    runId = run.id;
    let result: ExtractorResult;
    try {
      result = await extractor.extract(docType, text);
    } catch (err) {
      if (err instanceof LlmResponseError) {
        await prisma.extractionRun.update({ where: { id: run.id }, data: { rawResponse: toJson(err.raw) } });
        throw err.transient ? new TransientExtractionError(err.message) : new PermanentExtractionError(err.message);
      }
      throw err;
    }

    // 5. Hallucination defense: evidence must appear in THIS version's text, else → gap.
    const drafts = validateExtraction(docType, text, result.output);

    // 6. Commit.
    const outcome = await commitValues(prisma, { versionId, documentId: version.document.id, versionNumber: version.versionNumber, attempt, runId: run.id, text, drafts, result });
    log(`version ${versionId}: ${outcome} (attempt ${attempt})`);
    return outcome;
  } catch (err) {
    return await handleFailure(prisma, { versionId, attempt, runId, maxAttempts, err, log });
  } finally {
    clearInterval(heartbeat);
  }
}

/**
 * Detects the type of a document uploaded without one. Confident → stored (as "llm") unless a person
 * set a type meanwhile, whose choice wins. Not confident → permanent failure that the UI presents as
 * "which kind of document is this?"; choosing a type retries.
 */
async function detectType(
  prisma: PrismaClient,
  extractor: Extractor,
  ctx: { versionId: string; documentId: string; attempt: number; text: string },
  trackRun: (runId: string) => void,
): Promise<string> {
  const run = await prisma.extractionRun.create({
    data: { versionId: ctx.versionId, attempt: ctx.attempt, kind: "classify", model: extractor.model, prompt: renderClassificationPrompt(ctx.text) },
  });
  trackRun(run.id);
  let result: ClassifierResult;
  try {
    result = await extractor.classify(ctx.text);
  } catch (err) {
    if (err instanceof LlmResponseError) {
      await prisma.extractionRun.update({ where: { id: run.id }, data: { rawResponse: toJson(err.raw) } });
      throw err.transient ? new TransientExtractionError(err.message) : new PermanentExtractionError(err.message);
    }
    throw err;
  }
  await prisma.extractionRun.update({
    where: { id: run.id },
    data: { outcome: "succeeded", model: result.model, rawResponse: toJson(result.raw), usage: toJson(result.usage), finishedAt: new Date() },
  });

  const detected = confidentType(result.output);
  if (detected) {
    await prisma.document.updateMany({ where: { id: ctx.documentId, type: null }, data: { type: detected, typeSource: "llm" } });
  }
  const doc = await prisma.document.findUniqueOrThrow({ where: { id: ctx.documentId }, select: { type: true } });
  if (doc.type) return doc.type;
  throw new TypeUndeterminedError(`Couldn't determine the document type: ${result.output.reason}`);
}

async function handleFailure(
  prisma: PrismaClient,
  ctx: { versionId: string; attempt: number; runId: string | null; maxAttempts: number; err: unknown; log: (m: string) => void },
): Promise<ProcessOutcome> {
  const { versionId, attempt, runId, maxAttempts, err, log } = ctx;
  const message = err instanceof Error ? err.message : String(err);
  const permanent = err instanceof PermanentExtractionError || err instanceof PdfParseError;
  // A finished classification that couldn't decide is not a failed run: keep its outcome.
  const keepRun = err instanceof TypeUndeterminedError;
  const transient = !permanent;

  if (runId && !keepRun) {
    await prisma.extractionRun.update({ where: { id: runId }, data: { outcome: "failed", error: message, finishedAt: new Date() } });
  }

  const owned = { id: versionId, attempts: attempt, status: "extracting" as const };
  if (transient && attempt < maxAttempts) {
    // Back to queued *in Postgres* before asking BullMQ to retry: if Redis loses the delayed
    // retry, the sweeper still finds this version and re-enqueues it.
    await prisma.documentVersion.updateMany({ where: owned, data: { status: "queued", leaseExpiresAt: null, lastError: message } });
    log(`version ${versionId}: transient failure on attempt ${attempt}, will retry: ${message}`);
    throw new TransientExtractionError(message);
  }

  const lastError = transient ? `Gave up after ${attempt} attempts. Last error: ${message}` : message;
  await prisma.documentVersion.updateMany({ where: owned, data: { status: "failed", leaseExpiresAt: null, lastError } });
  log(`version ${versionId}: failed: ${lastError}`);
  return "failed";
}

interface CommitInput {
  versionId: string;
  documentId: string;
  versionNumber: number;
  attempt: number;
  runId: string;
  text: string;
  drafts: ValueDraft[];
  result: ExtractorResult;
}

async function commitValues(prisma: PrismaClient, input: CommitInput): Promise<ProcessOutcome> {
  const { versionId, attempt, runId, drafts, result } = input;

  return prisma.$transaction(async (tx) => {
    // Lock the version row so commit, supersede and lease recovery serialize on it.
    const [row] = await tx.$queryRaw<{ status: string; attempts: number }[]>`
      SELECT status::text AS status, attempts FROM "DocumentVersion" WHERE id = ${versionId} FOR UPDATE`;
    const finishRun = (outcome: "succeeded" | "failed", error?: string) =>
      tx.extractionRun.update({
        where: { id: runId },
        data: { outcome, error, rawResponse: toJson(result.raw), usage: toJson(result.usage), model: result.model, finishedAt: new Date() },
      });

    // Lost ownership (lease expired and another attempt took over): drop our results.
    if (!row || row.attempts !== attempt || (row.status !== "extracting" && row.status !== "superseded")) {
      await finishRun("failed", "Discarded: another attempt owns this version.");
      return "skipped";
    }

    const superseded = row.status === "superseded";
    // Idempotency backstop: values for a version are written at most once.
    const existing = await tx.extractedValue.count({ where: { versionId } });
    if (existing === 0) {
      const decisions = superseded ? null : await carryOverDecisions(tx, input);
      const rows = drafts.map((d) => {
        const decision = decisions?.get(d.field);
        return {
          id: randomUUID(),
          versionId,
          runId,
          field: d.field,
          fieldType: d.fieldType,
          value: d.value,
          evidence: d.evidence,
          evidenceStart: d.evidenceStart,
          evidenceEnd: d.evidenceEnd,
          gapReason: d.gapReason,
          previousValueId: decision?.previousValueId ?? null,
          reviewStatus: decision?.carry ? ("carried_over" as const) : ("pending" as const),
          carry: decision?.carry ?? null,
        };
      });
      await tx.extractedValue.createMany({ data: rows.map(({ carry: _carry, ...r }) => r), skipDuplicates: true });
      const carried = rows.filter((r) => r.carry);
      if (carried.length > 0) {
        await tx.review.createMany({
          data: carried.map((r) => ({
            valueId: r.id,
            action: r.carry!.action,
            correctedValue: r.carry!.correctedValue,
            note: r.carry!.note,
            carriedFromReviewId: r.carry!.id,
          })),
        });
      }
    }

    await finishRun("succeeded");
    if (superseded) {
      await tx.documentVersion.update({ where: { id: versionId }, data: { leaseExpiresAt: null } });
      return "superseded";
    }
    await tx.documentVersion.update({
      where: { id: versionId },
      data: { status: "extracted", extractedAt: new Date(), leaseExpiresAt: null, lastError: null },
    });
    return "extracted";
  });
}

/** Compares against the latest earlier version that finished extraction (the one reviewers worked on). */
async function carryOverDecisions(tx: Prisma.TransactionClient, input: CommitInput) {
  const base = await tx.documentVersion.findFirst({
    where: { documentId: input.documentId, versionNumber: { lt: input.versionNumber }, status: "extracted" },
    orderBy: { versionNumber: "desc" },
    include: { values: { include: { reviews: { orderBy: { createdAt: "desc" }, take: 1 } } } },
  });
  if (!base) return null;
  const baseValues: BaseValue[] = base.values.map((v) => {
    const r = v.reviews[0];
    return {
      id: v.id,
      field: v.field,
      fieldType: v.fieldType as FieldType,
      value: v.value,
      evidence: v.evidence,
      review: r ? { id: r.id, action: r.action, correctedValue: r.correctedValue, note: r.note } : null,
    };
  });
  const decisions = decideCarryOver(input.text, input.drafts, baseValues);
  return new Map(decisions.map((d) => [d.field, d]));
}
