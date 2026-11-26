import { readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { DocumentDetail } from "@lomi/core";
import { resetDb, testPrisma } from "@lomi/db/testing";
import { parsePdfText } from "@lomi/core/pdf";
import { createApp } from "../src/app.js";

const prisma = testPrisma();
const enqueued: string[] = [];
const app = createApp({ prisma, enqueue: async (id) => void enqueued.push(id) });

const fixture = (name: string) => readFileSync(path.resolve(import.meta.dirname, "../../../fixtures/documents", name));

beforeEach(async () => {
  enqueued.length = 0;
  await resetDb(prisma);
});
afterAll(() => prisma.$disconnect());

async function upload(type = "invoice", file = "invoice-001.pdf") {
  return request(app).post("/documents").field("type", type).attach("file", fixture(file), file);
}

/** Stands in for the worker: marks a version extracted with given values. */
async function fakeExtracted(versionId: string, values: { field: string; value: string | null; evidence?: string }[]) {
  const run = await prisma.extractionRun.create({ data: { versionId, attempt: 1, model: "fake", prompt: "p", outcome: "succeeded" } });
  await prisma.extractedValue.createMany({
    data: values.map((v) => ({
      versionId,
      runId: run.id,
      field: v.field,
      fieldType: v.field.includes("date") ? "date" : v.field === "total_amount" ? "money" : "string",
      value: v.value,
      evidence: v.evidence ?? null,
      gapReason: v.value === null ? "Not found in the document." : null,
    })),
  });
  await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracted", parsedText: "text", attempts: 1 } });
}

describe("POST /documents", () => {
  it("responds 202 immediately with a queued document and enqueues extraction", async () => {
    const started = Date.now();
    const res = await upload();
    expect(res.status).toBe(202);
    expect(Date.now() - started).toBeLessThan(2_000);
    const body = res.body as DocumentDetail;
    expect(body).toMatchObject({ type: "invoice", title: "invoice-001", status: "queued", values: [] });
    expect(enqueued).toEqual([body.currentVersion!.id]);
  });

  it("still succeeds when the enqueue is lost (the queued row is the durable record)", async () => {
    const offline = createApp({ prisma, enqueue: async () => {} });
    const res = await request(offline).post("/documents").field("type", "lease").attach("file", fixture("lease-excerpt-001.pdf"), "lease.pdf");
    expect(res.status).toBe(202);
    expect(await prisma.documentVersion.count({ where: { status: "queued" } })).toBe(1);
  });

  it("rejects unknown types and non-PDF files", async () => {
    expect((await upload("receipt")).status).toBe(400);
    const notPdf = await request(app).post("/documents").field("type", "invoice").attach("file", Buffer.from("hello"), "x.pdf");
    expect(notPdf.status).toBe(400);
    expect(notPdf.body.error.code).toBe("not_pdf");
  });
});

describe("document type", () => {
  const untyped = () => request(app).post("/documents").attach("file", fixture("invoice-001.pdf"), "invoice-001.pdf");
  const setType = (id: string, type: string) => request(app).post(`/documents/${id}/type`).send({ type });

  it("upload without a type is accepted; the type is left for detection", async () => {
    const res = await untyped();
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ type: null, typeSource: null, needsType: false, status: "queued" });
  });

  it("a type chosen at upload is recorded as the user's", async () => {
    expect((await upload()).body).toMatchObject({ type: "invoice", typeSource: "user" });
  });

  it("when detection couldn't decide, choosing a type retries extraction with it", async () => {
    const doc = (await untyped()).body as DocumentDetail;
    await prisma.documentVersion.update({
      where: { id: doc.currentVersion!.id },
      data: { status: "failed", attempts: 1, lastError: "Couldn't determine the document type: a purchase order" },
    });
    expect((await request(app).get(`/documents/${doc.id}`)).body.needsType).toBe(true);
    enqueued.length = 0;

    const res = await setType(doc.id, "invoice");
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ type: "invoice", typeSource: "user", needsType: false, status: "queued", currentVersion: { versionNumber: 1, attempts: 0 } });
    expect(enqueued).toEqual([doc.currentVersion!.id]);
  });

  it("changing a wrong type re-extracts the same PDF as a new version, keeping the old one", async () => {
    const doc = (await untyped()).body as DocumentDetail;
    await prisma.document.update({ where: { id: doc.id }, data: { type: "lease", typeSource: "llm" } });
    await fakeExtracted(doc.currentVersion!.id, [{ field: "tenant_name", value: "x", evidence: "x" }]);
    enqueued.length = 0;

    const res = await setType(doc.id, "invoice");
    expect(res.status).toBe(202);
    const body = res.body as DocumentDetail;
    expect(body).toMatchObject({ type: "invoice", typeSource: "user", status: "queued", currentVersion: { versionNumber: 2 } });
    expect(body.versions.map((v) => [v.versionNumber, v.status])).toEqual([[1, "extracted"], [2, "queued"]]);
    expect(enqueued).toEqual([body.currentVersion!.id]);
    const [v1, v2] = await prisma.documentVersion.findMany({ where: { documentId: doc.id }, orderBy: { versionNumber: "asc" } });
    expect(Buffer.from(v2!.pdf).equals(Buffer.from(v1!.pdf))).toBe(true);
    expect(await prisma.extractedValue.count({ where: { versionId: v1!.id } })).toBe(1);
  });

  it("rejects an unchanged or unknown type", async () => {
    const doc = (await upload()).body as DocumentDetail;
    expect((await setType(doc.id, "invoice")).body.error.code).toBe("type_unchanged");
    expect((await setType(doc.id, "receipt")).status).toBe(400);
    expect((await setType("nope", "invoice")).status).toBe(404);
  });

  it("match without a type compares against all documents", async () => {
    const doc = (await upload()).body as DocumentDetail;
    const text = await parsePdfText(new Uint8Array(fixture("invoice-001.pdf")));
    await prisma.documentVersion.update({ where: { id: doc.currentVersion!.id }, data: { status: "extracted", parsedText: text } });
    const res = await request(app).post("/documents/match").attach("file", fixture("invoice-001.v2.pdf"), "v2.pdf");
    expect(res.body.matches.map((m: { id: string }) => m.id)).toEqual([doc.id]);
  });
});

describe("POST /documents/match", () => {
  async function extractedInvoiceV1() {
    const doc = (await upload()).body as DocumentDetail;
    const text = await parsePdfText(new Uint8Array(fixture("invoice-001.pdf")));
    await prisma.documentVersion.update({ where: { id: doc.currentVersion!.id }, data: { status: "extracted", parsedText: text } });
    return doc;
  }
  const match = (type: string, file: string) =>
    request(app).post("/documents/match").field("type", type).attach("file", fixture(file), file);

  it("suggests the existing document when a revised PDF is uploaded as new", async () => {
    const doc = await extractedInvoiceV1();
    const res = await match("invoice", "invoice-001.v2.pdf");
    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({ id: doc.id, versionNumber: 1, identical: false });
    expect(res.body.matches[0].similarity).toBeGreaterThan(0.6);
  });

  it("flags an identical re-upload", async () => {
    await extractedInvoiceV1();
    expect((await match("invoice", "invoice-001.pdf")).body.matches[0]).toMatchObject({ identical: true, similarity: 1 });
  });

  it("does not suggest documents of another type or unrelated content", async () => {
    await extractedInvoiceV1();
    expect((await match("lease", "invoice-001.v2.pdf")).body.matches).toEqual([]);
    expect((await match("invoice", "lease-excerpt-001.pdf")).body.matches).toEqual([]);
  });
});

describe("versions", () => {
  it("a new version while the previous is still extracting supersedes it", async () => {
    const first = (await upload()).body as DocumentDetail;
    await prisma.documentVersion.update({ where: { id: first.currentVersion!.id }, data: { status: "extracting" } });

    const res = await request(app).post(`/documents/${first.id}/versions`).attach("file", fixture("invoice-001.v2.pdf"), "invoice-001.v2.pdf");
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ supersededVersions: 1, status: "queued", currentVersion: { versionNumber: 2 } });
    expect(res.body.versions.map((v: { status: string }) => v.status)).toEqual(["superseded", "queued"]);
  });

  it("older versions stay queryable", async () => {
    const doc = (await upload()).body as DocumentDetail;
    await fakeExtracted(doc.currentVersion!.id, [{ field: "invoice_number", value: "INV-1", evidence: "INV-1" }]);
    await request(app).post(`/documents/${doc.id}/versions`).attach("file", fixture("invoice-001.v2.pdf"), "v2.pdf");

    const v1 = await request(app).get(`/documents/${doc.id}/versions/1`);
    expect(v1.status).toBe(200);
    expect(v1.body).toMatchObject({ isCurrentVersion: false, version: { versionNumber: 1, status: "extracted" } });
    expect(v1.body.values).toHaveLength(1);
    expect((await request(app).get(`/documents/${doc.id}/versions/9`)).status).toBe(404);
  });
});

describe("POST /values/:id/review", () => {
  async function extractedDoc() {
    const doc = (await upload()).body as DocumentDetail;
    await fakeExtracted(doc.currentVersion!.id, [
      { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14" },
      { field: "total_amount", value: "5230.29", evidence: "Total Due: $5,230.29" },
      { field: "due_date", value: null },
    ]);
    const detail = (await request(app).get(`/documents/${doc.id}`)).body as DocumentDetail;
    const byField = Object.fromEntries(detail.values.map((v) => [v.field, v]));
    return { doc, byField };
  }

  it("approves as-is", async () => {
    const { doc, byField } = await extractedDoc();
    const res = await request(app).post(`/values/${byField.issue_date!.id}/review`).send({ action: "approve" });
    expect(res.status).toBe(200);
    const v = (res.body as DocumentDetail).values.find((x) => x.field === "issue_date")!;
    expect(v).toMatchObject({ reviewStatus: "approved", effectiveValue: "2025-09-14", review: { action: "approve" } });
    const progress = await request(app).get(`/documents/${doc.id}/progress`);
    expect(progress.body).toMatchObject({ total: 3, pending: 2, approved: 1, corrected: 0, carried_over: 0 });
  });

  it("stores corrections beside the extracted value, normalized, with a note", async () => {
    const { byField } = await extractedDoc();
    const res = await request(app)
      .post(`/values/${byField.total_amount!.id}/review`)
      .send({ action: "correct", value: "$5,320.29", note: "typo in extraction" });
    const v = (res.body as DocumentDetail).values.find((x) => x.field === "total_amount")!;
    expect(v).toMatchObject({
      value: "5230.29", // the LLM's value is untouched
      effectiveValue: "5320.29",
      reviewStatus: "corrected",
      review: { action: "correct", correctedValue: "5320.29", note: "typo in extraction" },
    });
  });

  it("lets a reviewer fill in a gap", async () => {
    const { byField } = await extractedDoc();
    const res = await request(app).post(`/values/${byField.due_date!.id}/review`).send({ action: "correct", value: "October 14, 2025" });
    expect((res.body as DocumentDetail).values.find((x) => x.field === "due_date")).toMatchObject({ value: null, effectiveValue: "2025-10-14" });
  });

  it("validates input", async () => {
    const { byField } = await extractedDoc();
    const id = byField.issue_date!.id;
    expect((await request(app).post(`/values/${id}/review`).send({ action: "correct" })).status).toBe(400);
    expect((await request(app).post(`/values/${id}/review`).send({ action: "correct", value: "not a date" })).body.error.code).toBe("invalid_value");
    expect((await request(app).post(`/values/${id}/review`).send({ action: "delete" })).status).toBe(400);
    expect((await request(app).post(`/values/nope/review`).send({ action: "approve" })).status).toBe(404);
  });

  it("refuses reviews on an older version", async () => {
    const { doc, byField } = await extractedDoc();
    await request(app).post(`/documents/${doc.id}/versions`).attach("file", fixture("invoice-001.v2.pdf"), "v2.pdf");
    const res = await request(app).post(`/values/${byField.issue_date!.id}/review`).send({ action: "approve" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("not_current_version");
  });
});

describe("POST /documents/:id/retry", () => {
  it("re-queues a failed version with a fresh attempt budget", async () => {
    const doc = (await upload()).body as DocumentDetail;
    await prisma.documentVersion.update({ where: { id: doc.currentVersion!.id }, data: { status: "failed", attempts: 3, lastError: "boom" } });
    enqueued.length = 0;
    const res = await request(app).post(`/documents/${doc.id}/retry`);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "queued", currentVersion: { attempts: 0, lastError: null } });
    expect(enqueued).toEqual([doc.currentVersion!.id]);
  });

  it("refuses to retry a version that is not failed", async () => {
    const doc = (await upload()).body as DocumentDetail;
    expect((await request(app).post(`/documents/${doc.id}/retry`)).status).toBe(409);
  });
});
