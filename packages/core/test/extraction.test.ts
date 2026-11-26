import { describe, expect, it } from "vitest";
import { parseLlmOutput, validateExtraction, extractionJsonSchema, InvalidLlmOutputError } from "../src/extraction.js";
import { INVOICE_V1, llmInvoiceV1 } from "./fixtures-text.js";

const byField = (drafts: ReturnType<typeof validateExtraction>) => Object.fromEntries(drafts.map((d) => [d.field, d]));

describe("validateExtraction", () => {
  it("keeps values whose evidence appears verbatim, with offsets", () => {
    const drafts = byField(validateExtraction("invoice", INVOICE_V1, parseLlmOutput(llmInvoiceV1)));
    expect(drafts.total_amount).toMatchObject({ value: "5230.29", gapReason: null });
    const t = drafts.total_amount!;
    expect(INVOICE_V1.slice(t.evidenceStart!, t.evidenceEnd!)).toBe("Total Due: $5,230.29");
    expect(Object.values(drafts).every((d) => d.value !== null)).toBe(true);
  });

  it("turns hallucinated evidence into a gap and discards the value", () => {
    const output = parseLlmOutput({
      fields: [{ field: "total_amount", value: "5230.29", evidence: "Amount payable: $5,230.29", gap_reason: null }],
    });
    const d = byField(validateExtraction("invoice", INVOICE_V1, output));
    expect(d.total_amount).toMatchObject({ value: null, evidence: null });
    expect(d.total_amount!.gapReason).toMatch(/not found verbatim/);
  });

  it("gaps a numeric value that is not in its (real) evidence", () => {
    const output = parseLlmOutput({
      fields: [{ field: "total_amount", value: "4815.00", evidence: "Total Due: $5,230.29", gap_reason: null }],
    });
    expect(byField(validateExtraction("invoice", INVOICE_V1, output)).total_amount!.gapReason).toMatch(/does not appear/);
  });

  it("records fields the model could not find, and fields it omitted, as gaps with reasons", () => {
    const output = parseLlmOutput({
      fields: [{ field: "due_date", value: null, evidence: null, gap_reason: "No due date stated." }],
    });
    const d = byField(validateExtraction("invoice", INVOICE_V1, output));
    expect(d.due_date).toMatchObject({ value: null, gapReason: "No due date stated." });
    expect(d.invoice_number).toMatchObject({ value: null, gapReason: "Model did not return this field." });
    expect(Object.keys(d)).toHaveLength(5);
  });

  it("gaps values that do not normalize to their type", () => {
    const output = parseLlmOutput({
      fields: [{ field: "issue_date", value: "mid September", evidence: "Issue Date: 2025-09-14", gap_reason: null }],
    });
    expect(byField(validateExtraction("invoice", INVOICE_V1, output)).issue_date!.gapReason).toMatch(/normalized/);
  });

  it("rejects output that does not match the schema", () => {
    expect(() => parseLlmOutput({ fields: [{ field: "x" }] })).toThrow(InvalidLlmOutputError);
  });

  it("builds a schema restricted to the document type's fields", () => {
    const schema = extractionJsonSchema("lease");
    expect(schema.properties.fields.items.properties.field.enum).toContain("monthly_rent");
  });
});
