import type { PrismaClient } from "./generated/prisma/client.js";

export interface NewVersionInput {
  fileName: string;
  pdf: Uint8Array;
  /** Set the document's type in the same transaction (a reviewer correcting a wrong type). */
  setType?: string;
}

/**
 * Adds a version to a document and makes it current, in one transaction.
 *
 * Supersede rule: any older version still `queued`/`extracting`/`failed` becomes `superseded`.
 * A queued one is then never claimed; an in-flight one may finish, but its values are kept for
 * history only. `extracted` versions are untouched: they keep their values and reviews and remain
 * the carry-over base for the new version.
 *
 * The caller enqueues the returned version id AFTER this commits. If that enqueue is lost
 * (Redis down, crash), the `queued` row is the durable record and the worker's sweeper enqueues it.
 */
export async function addDocumentVersion(prisma: PrismaClient, documentId: string, input: NewVersionInput) {
  return prisma.$transaction(async (tx) => {
    // Serialize concurrent uploads for the same document (version numbers + supersede).
    await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId} FOR UPDATE`;
    const last = await tx.documentVersion.findFirst({ where: { documentId }, orderBy: { versionNumber: "desc" } });
    const superseded = await tx.documentVersion.updateMany({
      where: { documentId, status: { in: ["queued", "extracting", "failed"] } },
      data: { status: "superseded", lastError: null },
    });
    const version = await tx.documentVersion.create({
      data: {
        documentId,
        versionNumber: (last?.versionNumber ?? 0) + 1,
        fileName: input.fileName,
        pdf: new Uint8Array(input.pdf),
      },
    });
    await tx.document.update({
      where: { id: documentId },
      data: { currentVersionId: version.id, ...(input.setType ? { type: input.setType, typeSource: "user" as const } : {}) },
    });
    return { version, supersededCount: superseded.count };
  });
}

export async function createDocument(
  prisma: PrismaClient,
  /** type omitted → unknown; the worker detects it before extracting. */
  input: NewVersionInput & { id?: string; type?: string | null; title: string },
) {
  const doc = await prisma.document.create({
    data: { id: input.id, type: input.type ?? null, typeSource: input.type ? "user" : null, title: input.title },
  });
  const { version } = await addDocumentVersion(prisma, doc.id, input);
  return { document: doc, version };
}
