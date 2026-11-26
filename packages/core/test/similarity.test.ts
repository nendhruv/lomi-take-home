import { describe, expect, it } from "vitest";
import { textSimilarity, VERSION_MATCH_THRESHOLD } from "../src/similarity.js";
import { INVOICE_V1, INVOICE_V2 } from "./fixtures-text.js";

describe("textSimilarity", () => {
  it("is 1 for identical text, regardless of whitespace and case", () => {
    expect(textSimilarity(INVOICE_V1, INVOICE_V1)).toBe(1);
    expect(textSimilarity(INVOICE_V1, INVOICE_V1.toUpperCase().replace(/ /g, "  "))).toBe(1);
  });

  it("flags the revised invoice as a likely new version", () => {
    const s = textSimilarity(INVOICE_V1, INVOICE_V2);
    expect(s).toBeGreaterThanOrEqual(VERSION_MATCH_THRESHOLD);
    expect(s).toBeLessThan(1);
  });

  it("does not match unrelated documents", () => {
    const lease = "RESIDENTIAL LEASE AGREEMENT\nTenant: Dana Okafor\nMonthly rent of $2,350.00\nTerm: twenty-four (24) months";
    expect(textSimilarity(INVOICE_V1, lease)).toBeLessThan(0.2);
    expect(textSimilarity("", INVOICE_V1)).toBe(0);
  });

  it("does not depend on line order", () => {
    const shuffled = INVOICE_V1.split("\n").reverse().join("\n");
    expect(textSimilarity(INVOICE_V1, shuffled)).toBe(1);
  });
});
