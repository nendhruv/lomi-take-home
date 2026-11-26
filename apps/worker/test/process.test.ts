import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addDocumentVersion, createDocument, type PrismaClient } from "@lomi/db";
import { processVersion, type ProcessDeps } from "../src/process.js";
import { PermanentExtractionError, TransientExtractionError } from "../src/llm.js";
import { FakeExtractor, gate, invoiceAnswer, pdf, resetDb, testPrisma } from "./helpers.js";

const prisma: PrismaClient = testPrisma();
const deps = (extractor = new FakeExtractor(), extra: Partial<ProcessDeps> = {}): ProcessDeps => ({
  prisma,
  extractor,
  leaseMs: 30_000,
  ...extra,
});

async function seedInvoice() {
  return createDocument(prisma, { type: "invoice", title: "Invoice", fileName: "invoice-001.pdf", pdf: pdf("invoice-001.pdf") });
}

async function approveAll(versionId: string) {
  const values = await prisma.extractedValue.findMany({ where: { versionId } });
  for (const v of values) {
    await prisma.review.create({ data: { valueId: v.id, action: "approve" } });
    await prisma.extractedValue.update({ where: { id: v.id }, data: { reviewStatus: "approved" } });
  }
}

beforeEach(() => resetDb(prisma));
afterAll(() => prisma.$disconnect());

describe("processVersion", () => {
  it("extracts, stores parsed text, values with validated evidence, and a debuggable run", async () => {
    const { version } = await seedInvoice();
    expect(await processVersion(deps(), version.id)).toBe("extracted");

    const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id }, include: { values: true, runs: true } });
    expect(v.status).toBe("extracted");
    expect(v.parsedText).toContain("Total Due: $5,230.29");
    expect(v.values).toHaveLength(5);
    const total = v.values.find((x) => x.field === "total_amount")!;
    expect(total).toMatchObject({ value: "5230.29", reviewStatus: "pending" });
    expect(v.parsedText!.slice(total.evidenceStart!, total.evidenceEnd!)).toBe(total.evidence);
    expect(v.runs).toHaveLength(1);
    expect(v.runs[0]).toMatchObject({ outcome: "succeeded", attempt: 1 });
    expect(v.runs[0]!.prompt).toContain("<document>");
    expect(v.runs[0]!.rawResponse).toBeTruthy();
  });

  it("stores hallucinated evidence as a gap, never as a value", async () => {
    const { version } = await seedInvoice();
    const lying = new FakeExtractor((_t, text) => ({
      fields: invoiceAnswer(text).fields.map((f) =>
        f.field === "total_amount" ? { ...f, evidence: "Amount payable: $5,230.29" } : f,
      ),
    }));
    await processVersion(deps(lying), version.id);
    const total = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: version.id, field: "total_amount" } });
    expect(total).toMatchObject({ value: null, evidence: null });
    expect(total.gapReason).toMatch(/not found verbatim/);
  });

  describe("idempotency", () => {
    it("a second run of the same version is a no-op", async () => {
      const { version } = await seedInvoice();
      const fake = new FakeExtractor();
      await processVersion(deps(fake), version.id);
      expect(await processVersion(deps(fake), version.id)).toBe("skipped");
      expect(fake.calls).toBe(1);
      expect(await prisma.extractedValue.count({ where: { versionId: version.id } })).toBe(5);
    });

    it("concurrent runs (impatient user, duplicate job) produce one set of values", async () => {
      const { version } = await seedInvoice();
      const outcomes = await Promise.all([1, 2, 3].map(() => processVersion(deps(), version.id)));
      expect(outcomes.filter((o) => o === "extracted")).toHaveLength(1);
      expect(await prisma.extractedValue.count({ where: { versionId: version.id } })).toBe(5);
    });

    it("crash recovery after values were committed does not duplicate them", async () => {
      const { version } = await seedInvoice();
      await processVersion(deps(), version.id);
      // Simulate: the worker crashed after commit but the row looks abandoned.
      await prisma.documentVersion.update({
        where: { id: version.id },
        data: { status: "extracting", leaseExpiresAt: new Date(Date.now() - 1000) },
      });
      expect(await processVersion(deps(), version.id)).toBe("extracted");
      expect(await prisma.extractedValue.count({ where: { versionId: version.id } })).toBe(5);
    });

    it("an attempt that lost its lease to another attempt discards its results", async () => {
      const { version } = await seedInvoice();
      const g = gate();
      const slow = new FakeExtractor(async (_t, text) => {
        await g.opened;
        return invoiceAnswer(text);
      });
      const first = processVersion(deps(slow, { leaseMs: 50 }), version.id);
      await new Promise((r) => setTimeout(r, 150)); // lease expires (no heartbeat fast enough)
      await prisma.documentVersion.update({ where: { id: version.id }, data: { leaseExpiresAt: new Date(0) } });
      const second = await processVersion(deps(new FakeExtractor()), version.id);
      g.open();
      expect(second).toBe("extracted");
      expect(await first).toBe("skipped");
      expect(await prisma.extractedValue.count({ where: { versionId: version.id } })).toBe(5);
    });
  });

  describe("failures are states", () => {
    it("transient errors put the version back to queued (durably) and ask for a retry", async () => {
      const { version } = await seedInvoice();
      const flaky = new FakeExtractor(() => {
        throw new TransientExtractionError("529 overloaded");
      });
      await expect(processVersion(deps(flaky), version.id)).rejects.toBeInstanceOf(TransientExtractionError);
      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id }, include: { runs: true } });
      expect(v).toMatchObject({ status: "queued", attempts: 1, lastError: "529 overloaded" });
      expect(v.runs[0]).toMatchObject({ outcome: "failed", error: "529 overloaded" });
    });

    it("gives up after max attempts and is visibly failed", async () => {
      const { version } = await seedInvoice();
      const flaky = new FakeExtractor(() => {
        throw new TransientExtractionError("timeout");
      });
      await expect(processVersion(deps(flaky), version.id)).rejects.toThrow();
      await expect(processVersion(deps(flaky), version.id)).rejects.toThrow();
      expect(await processVersion(deps(flaky), version.id)).toBe("failed");
      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } });
      expect(v.status).toBe("failed");
      expect(v.lastError).toMatch(/Gave up after 3 attempts/);
    });

    it("permanent errors fail immediately", async () => {
      const { version } = await seedInvoice();
      const badKey = new FakeExtractor(() => {
        throw new PermanentExtractionError("LLM authentication failed");
      });
      expect(await processVersion(deps(badKey), version.id)).toBe("failed");
      expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } })).toMatchObject({
        status: "failed",
        attempts: 1,
        lastError: "LLM authentication failed",
      });
    });

    it("an unparseable PDF fails permanently", async () => {
      const { version } = await createDocument(prisma, { type: "invoice", title: "Broken", fileName: "x.pdf", pdf: new TextEncoder().encode("not a pdf") });
      expect(await processVersion(deps(), version.id)).toBe("failed");
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } })).lastError).toMatch(/Could not parse PDF/);
    });
  });
});

describe("re-extraction", () => {
  it("invoice v2 carries over 3 reviews and leaves exactly the 2 changed values pending", async () => {
    const { document, version: v1 } = await seedInvoice();
    await processVersion(deps(), v1.id);
    await approveAll(v1.id);
    // Correct one value, to prove corrections carry over too.
    const vendor = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v1.id, field: "vendor_name" } });
    await prisma.review.create({ data: { valueId: vendor.id, action: "correct", correctedValue: "Meridian Office Supplies, LLC", note: "legal name" } });
    await prisma.extractedValue.update({ where: { id: vendor.id }, data: { reviewStatus: "corrected" } });

    const { version: v2 } = await addDocumentVersion(prisma, document.id, { fileName: "invoice-001.v2.pdf", pdf: pdf("invoice-001.v2.pdf") });
    expect(await processVersion(deps(), v2.id)).toBe("extracted");

    const values = await prisma.extractedValue.findMany({
      where: { versionId: v2.id },
      include: { reviews: true, previousValue: true },
      orderBy: { field: "asc" },
    });
    const status = Object.fromEntries(values.map((v) => [v.field, v.reviewStatus]));
    expect(status).toEqual({
      due_date: "pending",
      invoice_number: "carried_over",
      issue_date: "carried_over",
      total_amount: "pending",
      vendor_name: "carried_over",
    });
    const total = values.find((v) => v.field === "total_amount")!;
    expect(total.value).toBe("6126.45");
    expect(total.previousValue?.value).toBe("5230.29");
    const carriedVendor = values.find((v) => v.field === "vendor_name")!;
    expect(carriedVendor.reviews[0]).toMatchObject({ action: "correct", correctedValue: "Meridian Office Supplies, LLC" });
    expect(carriedVendor.reviews[0]!.carriedFromReviewId).toBeTruthy();

    // Nothing from v1 was touched.
    expect(await prisma.extractedValue.count({ where: { versionId: v1.id } })).toBe(5);
    expect(await prisma.review.count({ where: { value: { versionId: v1.id } } })).toBe(6);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe("extracted");
  });

  it("a new version mid-extraction supersedes the old one; the old run's values are kept for history only", async () => {
    const { document, version: v1 } = await seedInvoice();
    const g = gate();
    const slow = new FakeExtractor(async (_t, text) => {
      await g.opened;
      return invoiceAnswer(text);
    });
    const inflight = processVersion(deps(slow), v1.id);
    await new Promise((r) => setTimeout(r, 100));
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe("extracting");

    const { version: v2, supersededCount } = await addDocumentVersion(prisma, document.id, { fileName: "v2.pdf", pdf: pdf("invoice-001.v2.pdf") });
    expect(supersededCount).toBe(1);
    g.open();
    expect(await inflight).toBe("superseded");
    expect(await prisma.extractedValue.count({ where: { versionId: v1.id } })).toBe(5);

    expect(await processVersion(deps(), v2.id)).toBe("extracted");
    // v1 never reached `extracted`, so it is not a carry-over base: everything in v2 is fresh.
    const v2Values = await prisma.extractedValue.findMany({ where: { versionId: v2.id } });
    expect(v2Values.every((v) => v.reviewStatus === "pending" && v.previousValueId === null)).toBe(true);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).currentVersionId).toBe(v2.id);
  });

  it("a superseded version that never started is never extracted", async () => {
    const { document, version: v1 } = await seedInvoice();
    await addDocumentVersion(prisma, document.id, { fileName: "v2.pdf", pdf: pdf("invoice-001.v2.pdf") });
    const fake = new FakeExtractor();
    expect(await processVersion(deps(fake), v1.id)).toBe("skipped");
    expect(fake.calls).toBe(0);
  });
});
