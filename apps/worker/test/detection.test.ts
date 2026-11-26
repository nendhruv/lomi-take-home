import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDocument, type PrismaClient } from "@lomi/db";
import { processVersion } from "../src/process.js";
import { FakeExtractor, gate, pdf, resetDb, testPrisma } from "./helpers.js";

const prisma: PrismaClient = testPrisma();
const run = (extractor: FakeExtractor, versionId: string) => processVersion({ prisma, extractor, leaseMs: 30_000 }, versionId);
const untypedInvoice = () =>
  createDocument(prisma, { title: "Unknown upload", fileName: "invoice-001.pdf", pdf: pdf("invoice-001.pdf") });

beforeEach(() => resetDb(prisma));
afterAll(() => prisma.$disconnect());

describe("document type detection", () => {
  it("detects the type when none was given, records it as AI-detected, then extracts", async () => {
    const { document, version } = await untypedInvoice();
    expect(document).toMatchObject({ type: null, typeSource: null });
    const fake = new FakeExtractor();
    expect(await run(fake, version.id)).toBe("extracted");

    expect(await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).toMatchObject({ type: "invoice", typeSource: "llm" });
    expect(await prisma.extractedValue.count({ where: { versionId: version.id } })).toBe(5);
    const runs = await prisma.extractionRun.findMany({ where: { versionId: version.id }, orderBy: { startedAt: "asc" } });
    expect(runs.map((r) => [r.kind, r.outcome])).toEqual([
      ["classify", "succeeded"],
      ["extract", "succeeded"],
    ]);
    expect(runs[0]!.prompt).toContain("Possible types:");
  });

  it("never classifies when the uploader chose a type", async () => {
    const { version } = await createDocument(prisma, { type: "invoice", title: "Typed", fileName: "i.pdf", pdf: pdf("invoice-001.pdf") });
    const fake = new FakeExtractor(undefined, () => {
      throw new Error("classify must not be called");
    });
    expect(await run(fake, version.id)).toBe("extracted");
    expect(fake.classifyCalls).toBe(0);
  });

  it.each([
    { type: "unknown", confidence: "high" as const, reason: "This is a purchase order." },
    { type: "invoice", confidence: "low" as const, reason: "Could be an invoice or a quote." },
  ])("asks the reviewer when detection can't decide ($type/$confidence)", async (answer) => {
    const { document, version } = await untypedInvoice();
    const fake = new FakeExtractor(undefined, () => answer);
    expect(await run(fake, version.id)).toBe("failed");
    expect(fake.calls).toBe(0); // no extraction with a guessed field set
    expect((await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).type).toBeNull();
    const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id }, include: { runs: true } });
    expect(v.status).toBe("failed");
    expect(v.lastError).toBe(`Couldn't determine the document type: ${answer.reason}`);
    expect(v.runs).toEqual([expect.objectContaining({ kind: "classify", outcome: "succeeded" })]);
  });

  it("a type chosen by a person during detection wins over the LLM's guess", async () => {
    const { document, version } = await untypedInvoice();
    const g = gate();
    const fake = new FakeExtractor(undefined, async () => {
      await g.opened;
      return { type: "lease", confidence: "high", reason: "looks like a lease" };
    });
    const inflight = run(fake, version.id);
    await new Promise((r) => setTimeout(r, 100));
    await prisma.document.update({ where: { id: document.id }, data: { type: "invoice", typeSource: "user" } });
    g.open();
    expect(await inflight).toBe("extracted");
    expect(await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).toMatchObject({ type: "invoice", typeSource: "user" });
  });
});
