import express, { type Express, type Request } from "express";
import multer from "multer";
import { z } from "zod";
import {
  DOCUMENT_TYPES,
  isDocumentType,
  normalizeValue,
  reviewRequestSchema,
  setTypeRequestSchema,
  textSimilarity,
  VERSION_MATCH_THRESHOLD,
  type DocumentMatch,
  type FieldType,
} from "@lomi/core";
import { parsePdfText } from "@lomi/core/pdf";
import { addDocumentVersion, createDocument, type PrismaClient } from "@lomi/db";
import type { Enqueue } from "./enqueue.js";
import { badRequest, conflict, errorHandler, notFound } from "./errors.js";
import { getDocumentDetail, listDocuments, progressFor, emptyProgress } from "./views.js";

export interface AppDeps {
  prisma: PrismaClient;
  enqueue: Enqueue;
  maxUploadBytes?: number;
}

/** type is optional: when omitted, the worker detects it with the LLM before extracting. */
const createDocumentBody = z.object({
  type: z
    .string()
    .optional()
    .transform((t) => t?.trim() || undefined)
    .refine((t) => t === undefined || isDocumentType(t), { message: `type must be one of: ${DOCUMENT_TYPES.join(", ")}` }),
  title: z.string().trim().max(300).optional(),
});

export function createApp({ prisma, enqueue, maxUploadBytes = 10 * 1024 * 1024 }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxUploadBytes, files: 1 } });

  function requirePdf(req: Request): Express.Multer.File {
    const file = req.file;
    if (!file) throw badRequest('Missing PDF file (multipart field "file").', "missing_file");
    if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw badRequest("Uploaded file is not a PDF.", "not_pdf");
    }
    return file;
  }

  app.get("/health", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true });
  });

  app.get("/documents", async (_req, res) => {
    res.json({ documents: await listDocuments(prisma) });
  });

  /**
   * Upload responds as soon as the row is committed. Extraction is enqueued after commit and
   * never awaited; if the enqueue is lost, the worker's sweeper picks the queued row up.
   */
  app.post("/documents", upload.single("file"), async (req, res) => {
    const body = createDocumentBody.parse(req.body);
    const file = requirePdf(req);
    const { document, version } = await createDocument(prisma, {
      type: body.type,
      title: body.title || file.originalname.replace(/\.pdf$/i, ""),
      fileName: file.originalname,
      pdf: file.buffer,
    });
    await enqueue(version.id);
    res.status(202).location(`/documents/${document.id}`).json(await getDocumentDetail(prisma, document.id));
  });

  /**
   * Pre-upload check: does this PDF look like a new version of an existing document?
   * Parses text only (milliseconds, no LLM) and compares it with each same-type document's
   * current version. Read-only; the client asks the user before calling /versions.
   */
  app.post("/documents/match", upload.single("file"), async (req, res) => {
    const { type } = createDocumentBody.pick({ type: true }).parse(req.body);
    const file = requirePdf(req);
    let text: string;
    try {
      text = await parsePdfText(file.buffer);
    } catch {
      res.json({ matches: [] }); // unparseable: no suggestion; the upload itself will fail visibly
      return;
    }
    const candidates = await prisma.document.findMany({
      // No type given: compare against every document (the upload's type will be detected later).
      where: { ...(type ? { type } : {}), currentVersion: { parsedText: { not: null } } },
      select: { id: true, title: true, type: true, currentVersion: { select: { versionNumber: true, parsedText: true } } },
    });
    const matches: DocumentMatch[] = candidates
      .map((d) => {
        const similarity = textSimilarity(text, d.currentVersion!.parsedText!);
        return {
          id: d.id,
          title: d.title,
          type: d.type,
          versionNumber: d.currentVersion!.versionNumber,
          similarity: Math.round(similarity * 100) / 100,
          identical: d.currentVersion!.parsedText === text,
        };
      })
      .filter((m) => m.similarity >= VERSION_MATCH_THRESHOLD)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);
    res.json({ matches });
  });

  app.post("/documents/:id/versions", upload.single("file"), async (req, res) => {
    const id = req.params.id as string;
    const file = requirePdf(req);
    if (!(await prisma.document.findUnique({ where: { id }, select: { id: true } }))) throw notFound("Document");
    const { version, supersededCount } = await addDocumentVersion(prisma, id, { fileName: file.originalname, pdf: file.buffer });
    await enqueue(version.id);
    res
      .status(202)
      .location(`/documents/${id}`)
      .json({ ...(await getDocumentDetail(prisma, id)), supersededVersions: supersededCount });
  });

  app.get("/documents/:id", async (req, res) => {
    const detail = await getDocumentDetail(prisma, req.params.id as string);
    if (!detail) throw notFound("Document");
    res.json(detail);
  });

  app.get("/documents/:id/versions/:n", async (req, res) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1) throw badRequest("Version must be a positive integer.");
    const detail = await getDocumentDetail(prisma, req.params.id as string, n);
    if (!detail) throw notFound("Document version");
    res.json(detail);
  });

  app.get("/documents/:id/progress", async (req, res) => {
    const doc = await prisma.document.findUnique({
      where: { id: req.params.id as string },
      select: { currentVersionId: true, currentVersion: { select: { status: true, versionNumber: true } } },
    });
    if (!doc) throw notFound("Document");
    const progress = doc.currentVersionId ? (await progressFor(prisma, [doc.currentVersionId])).get(doc.currentVersionId) : undefined;
    res.json({
      versionNumber: doc.currentVersion?.versionNumber ?? null,
      status: doc.currentVersion?.status ?? null,
      ...(progress ?? emptyProgress()),
    });
  });

  /**
   * Set or change a document's type (always recorded as chosen by a person).
   *  - Type not known yet (detection couldn't decide): set it and, if the current version failed for
   *    that reason, retry it — extraction now runs with the chosen type.
   *  - Type already set (e.g. the LLM guessed wrong): re-extract the same PDF as a NEW version with the
   *    new type. The wrongly-typed version and its reviews stay in history; nothing is deleted.
   */
  app.post("/documents/:id/type", async (req, res) => {
    const id = req.params.id as string;
    const { type } = setTypeRequestSchema.parse(req.body);
    const doc = await prisma.document.findUnique({
      where: { id },
      select: { type: true, currentVersionId: true, currentVersion: { select: { fileName: true, pdf: true } } },
    });
    if (!doc?.currentVersionId || !doc.currentVersion) throw notFound("Document");
    if (doc.type === type) throw conflict(`Document is already of type ${type}.`, "type_unchanged");

    if (doc.type === null) {
      const set = await prisma.document.updateMany({ where: { id, type: null }, data: { type, typeSource: "user" } });
      if (set.count === 0) throw conflict("The type was just set by someone else; reload.", "type_changed");
      const retried = await prisma.documentVersion.updateMany({
        where: { id: doc.currentVersionId, status: "failed" },
        data: { status: "queued", attempts: 0, lastError: null, leaseExpiresAt: null },
      });
      if (retried.count > 0) await enqueue(doc.currentVersionId);
    } else {
      const { version } = await addDocumentVersion(prisma, id, {
        fileName: doc.currentVersion.fileName,
        pdf: doc.currentVersion.pdf,
        setType: type,
      });
      await enqueue(version.id);
    }
    res.status(202).json(await getDocumentDetail(prisma, id));
  });

  /** Manual retry of a failed current version. Resets its attempt budget. */
  app.post("/documents/:id/retry", async (req, res) => {
    const id = req.params.id as string;
    const doc = await prisma.document.findUnique({ where: { id }, select: { currentVersionId: true } });
    if (!doc?.currentVersionId) throw notFound("Document");
    const updated = await prisma.documentVersion.updateMany({
      where: { id: doc.currentVersionId, status: "failed" },
      data: { status: "queued", attempts: 0, lastError: null, leaseExpiresAt: null },
    });
    if (updated.count === 0) throw conflict("Only a failed version can be retried.", "not_failed");
    await enqueue(doc.currentVersionId);
    res.status(202).json(await getDocumentDetail(prisma, id));
  });

  /**
   * Review = approve or correct. Corrections live beside the extracted value (a Review row);
   * the extracted value itself is never modified. Only values of the current, extracted version
   * can be reviewed — older versions are history, which is also what makes carry-over race-free.
   */
  app.post("/values/:id/review", async (req, res) => {
    const body = reviewRequestSchema.parse(req.body);
    const value = await prisma.extractedValue.findUnique({
      where: { id: req.params.id as string },
      include: { version: { select: { id: true, status: true, documentId: true, currentOf: { select: { id: true } } } } },
    });
    if (!value) throw notFound("Value");
    if (!value.version.currentOf) throw conflict("This value belongs to an older version; review the current version instead.", "not_current_version");
    if (value.version.status !== "extracted") throw conflict("This version is not extracted.", "not_extracted");

    let correctedValue: string | null = null;
    if (body.action === "correct") {
      const normalized = normalizeValue(value.fieldType as FieldType, body.value);
      if (!normalized.ok) throw badRequest(`Invalid ${value.fieldType}: ${normalized.reason}`, "invalid_value");
      correctedValue = normalized.value;
    }

    await prisma.$transaction([
      prisma.review.create({ data: { valueId: value.id, action: body.action, correctedValue, note: body.note || null } }),
      prisma.extractedValue.update({
        where: { id: value.id },
        data: { reviewStatus: body.action === "approve" ? "approved" : "corrected" },
      }),
    ]);
    res.json(await getDocumentDetail(prisma, value.version.documentId));
  });

  app.use(errorHandler);
  return app;
}
