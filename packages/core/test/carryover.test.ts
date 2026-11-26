import { describe, expect, it } from "vitest";
import { decideCarryOver, type BaseValue } from "../src/carryover.js";
import { parseLlmOutput, validateExtraction } from "../src/extraction.js";
import { INVOICE_V1, INVOICE_V2, llmInvoiceV1, llmInvoiceV2 } from "./fixtures-text.js";

function reviewedBase(): BaseValue[] {
  return validateExtraction("invoice", INVOICE_V1, parseLlmOutput(llmInvoiceV1)).map((d, i) => ({
    id: `v1-${d.field}`,
    field: d.field,
    fieldType: d.fieldType,
    value: d.value,
    evidence: d.evidence,
    review: { id: `r${i}`, action: "approve", correctedValue: null, note: null },
  }));
}

describe("decideCarryOver on the fixture invoice v1 → v2", () => {
  const v2 = validateExtraction("invoice", INVOICE_V2, parseLlmOutput(llmInvoiceV2));

  it("leaves exactly the two changed fields pending", () => {
    const decisions = decideCarryOver(INVOICE_V2, v2, reviewedBase());
    const pending = decisions.filter((d) => d.carry === null).map((d) => d.field).sort();
    expect(pending).toEqual(["due_date", "total_amount"]);
    expect(decisions.filter((d) => d.carry).map((d) => d.field).sort()).toEqual(["invoice_number", "issue_date", "vendor_name"]);
    expect(decisions.every((d) => d.previousValueId?.startsWith("v1-"))).toBe(true);
  });

  it("carries corrections, not just approvals", () => {
    const base = reviewedBase().map((b) =>
      b.field === "vendor_name" ? { ...b, review: { id: "rc", action: "correct" as const, correctedValue: "Meridian Office Supplies, LLC", note: "legal name" } } : b,
    );
    const vendor = decideCarryOver(INVOICE_V2, v2, base).find((d) => d.field === "vendor_name")!;
    expect(vendor.carry).toMatchObject({ action: "correct", correctedValue: "Meridian Office Supplies, LLC" });
  });

  it("does not carry when the previous value was never reviewed", () => {
    const base = reviewedBase().map((b) => ({ ...b, review: null }));
    expect(decideCarryOver(INVOICE_V2, v2, base).every((d) => d.carry === null && d.reason === "previous_not_reviewed")).toBe(true);
  });

  it("goes pending when the old quote vanished even if the value is equal", () => {
    const shifted = INVOICE_V2.replace("Issue Date: 2025-09-14", "Date of issue: 2025-09-14");
    const d = decideCarryOver(shifted, v2, reviewedBase()).find((x) => x.field === "issue_date")!;
    expect(d).toMatchObject({ carry: null, reason: "evidence_changed" });
  });

  it("is unaffected by text moving around or reflowing whitespace", () => {
    const reflowed = `Some new preamble line\n\n${INVOICE_V2.replace(/ /g, "  ")}`;
    const decisions = decideCarryOver(reflowed, v2, reviewedBase());
    expect(decisions.filter((d) => d.carry).map((d) => d.field).sort()).toEqual(["invoice_number", "issue_date", "vendor_name"]);
  });

  it("goes pending when the field became a gap", () => {
    const withGap = v2.map((d) => (d.field === "vendor_name" ? { ...d, value: null } : d));
    expect(decideCarryOver(INVOICE_V2, withGap, reviewedBase()).find((d) => d.field === "vendor_name")).toMatchObject({ reason: "now_a_gap", carry: null });
  });
});
