/** Read models: Postgres rows → the API contract in @lomi/core. */
import {
  fieldsFor,
  isDocumentType,
  sameValue,
  type DocumentDetail,
  type DocumentSummary,
  type FieldType,
  type Progress,
  type ReviewView,
  type ValueView,
  type VersionSummary,
} from "@lomi/core";
import type { Prisma, PrismaClient } from "@lomi/db";

type VersionRow = Prisma.DocumentVersionGetPayload<{ omit: { pdf: true; parsedText: true } }>;
type ReviewRow = Prisma.ReviewGetPayload<object>;

const versionSelect = { omit: { pdf: true, parsedText: true } } as const;
const latestReview = { orderBy: { createdAt: "desc" }, take: 1 } as const;

export function versionView(v: VersionRow): VersionSummary {
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    status: v.status,
    fileName: v.fileName,
    attempts: v.attempts,
    lastError: v.lastError,
    createdAt: v.createdAt.toISOString(),
    extractedAt: v.extractedAt?.toISOString() ?? null,
  };
}

function reviewView(r: ReviewRow | undefined): ReviewView | null {
  if (!r) return null;
  return {
    id: r.id,
    action: r.action,
    correctedValue: r.correctedValue,
    note: r.note,
    carriedFromReviewId: r.carriedFromReviewId,
    createdAt: r.createdAt.toISOString(),
  };
}

export function emptyProgress(): Progress {
  return { total: 0, pending: 0, approved: 0, corrected: 0, carried_over: 0 };
}

/** Review progress for many versions in one query. */
export async function progressFor(prisma: PrismaClient, versionIds: string[]): Promise<Map<string, Progress>> {
  const rows = await prisma.extractedValue.groupBy({
    by: ["versionId", "reviewStatus"],
    where: { versionId: { in: versionIds } },
    _count: { _all: true },
  });
  const out = new Map<string, Progress>();
  for (const r of rows) {
    const p = out.get(r.versionId) ?? emptyProgress();
    p[r.reviewStatus] += r._count._all;
    p.total += r._count._all;
    out.set(r.versionId, p);
  }
  return out;
}

export async function listDocuments(prisma: PrismaClient): Promise<DocumentSummary[]> {
  const docs = await prisma.document.findMany({
    orderBy: { createdAt: "asc" },
    include: { currentVersion: versionSelect },
  });
  const progress = await progressFor(prisma, docs.flatMap((d) => (d.currentVersionId ? [d.currentVersionId] : [])));
  return docs.map((d) => ({
    id: d.id,
    type: d.type,
    typeSource: d.typeSource,
    needsType: d.type === null && d.currentVersion?.status === "failed",
    title: d.title,
    status: d.currentVersion?.status ?? null,
    currentVersion: d.currentVersion ? versionView(d.currentVersion) : null,
    progress: (d.currentVersionId && progress.get(d.currentVersionId)) || emptyProgress(),
    updatedAt: (d.currentVersion?.updatedAt ?? d.updatedAt).toISOString(),
  }));
}

/** Full detail for the current version, or for a specific (older) version when versionNumber is given. */
export async function getDocumentDetail(prisma: PrismaClient, documentId: string, versionNumber?: number): Promise<DocumentDetail | null> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    include: { currentVersion: versionSelect, versions: { ...versionSelect, orderBy: { versionNumber: "asc" } } },
  });
  if (!doc) return null;

  const shown = versionNumber === undefined ? doc.currentVersion : doc.versions.find((v) => v.versionNumber === versionNumber);
  if (versionNumber !== undefined && !shown) return null;

  const [textRow, values, progress] = await Promise.all([
    shown ? prisma.documentVersion.findUnique({ where: { id: shown.id }, select: { parsedText: true } }) : null,
    shown
      ? prisma.extractedValue.findMany({
          where: { versionId: shown.id },
          orderBy: { createdAt: "asc" },
          include: {
            reviews: latestReview,
            previousValue: { include: { reviews: latestReview, version: { select: { versionNumber: true } } } },
          },
        })
      : [],
    progressFor(prisma, doc.currentVersionId ? [doc.currentVersionId] : []),
  ]);

  const valueViews: ValueView[] = values.map((v) => {
    const review = v.reviews[0];
    const prev = v.previousValue;
    const fieldType = v.fieldType as FieldType;
    return {
      id: v.id,
      field: v.field,
      fieldType,
      value: v.value,
      effectiveValue: review?.action === "correct" ? review.correctedValue : v.value,
      evidence: v.evidence,
      evidenceStart: v.evidenceStart,
      evidenceEnd: v.evidenceEnd,
      gapReason: v.gapReason,
      reviewStatus: v.reviewStatus,
      review: reviewView(review),
      previous: prev
        ? {
            id: prev.id,
            versionNumber: prev.version.versionNumber,
            value: prev.value,
            evidence: prev.evidence,
            gapReason: prev.gapReason,
            reviewStatus: prev.reviewStatus,
            review: reviewView(prev.reviews[0]),
          }
        : null,
      changedFromPrevious: prev ? !(prev.value === v.value || sameValue(fieldType, prev.value, v.value)) : false,
    };
  });

  // Stable order: the field order defined for the document type.
  if (isDocumentType(doc.type)) {
    const order = new Map(fieldsFor(doc.type).map((f, i) => [f.field, i]));
    valueViews.sort((a, b) => (order.get(a.field) ?? 99) - (order.get(b.field) ?? 99));
  }

  return {
    id: doc.id,
    type: doc.type,
    typeSource: doc.typeSource,
    needsType: doc.type === null && doc.currentVersion?.status === "failed",
    title: doc.title,
    status: doc.currentVersion?.status ?? null,
    currentVersion: doc.currentVersion ? versionView(doc.currentVersion) : null,
    progress: (doc.currentVersionId && progress.get(doc.currentVersionId)) || emptyProgress(),
    updatedAt: (doc.currentVersion?.updatedAt ?? doc.updatedAt).toISOString(),
    version: shown ? versionView(shown) : null,
    isCurrentVersion: !!shown && shown.id === doc.currentVersionId,
    versions: doc.versions.map(versionView),
    parsedText: textRow?.parsedText ?? null,
    values: valueViews,
  };
}
