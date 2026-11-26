import { describe, expect, it } from "vitest";
import {
  buildClassificationPrompt,
  classificationJsonSchema,
  confidentType,
  InvalidClassificationError,
  parseClassification,
} from "../src/classification.js";

describe("classification", () => {
  it("prompt lists every type with its fields, and truncates long text", () => {
    const { user } = buildClassificationPrompt("x".repeat(10_000));
    for (const t of ["invoice", "lease", "market_report"]) expect(user).toContain(`- ${t}:`);
    expect(user).toContain("monthly_rent");
    expect(user.length).toBeLessThan(7_500);
  });

  it("schema allows only known types or unknown", () => {
    expect(classificationJsonSchema().properties.type.enum).toEqual(["invoice", "lease", "market_report", "unknown"]);
  });

  it("accepts a confident known type", () => {
    expect(confidentType(parseClassification({ type: "lease", confidence: "medium", reason: "a lease" }))).toBe("lease");
  });

  it("asks the reviewer when unknown or low confidence", () => {
    expect(confidentType(parseClassification({ type: "unknown", confidence: "high", reason: "a purchase order" }))).toBeNull();
    expect(confidentType(parseClassification({ type: "invoice", confidence: "low", reason: "maybe" }))).toBeNull();
    expect(confidentType(parseClassification({ type: "receipt", confidence: "high", reason: "?" }))).toBeNull();
  });

  it("rejects malformed output", () => {
    expect(() => parseClassification({ type: "invoice" })).toThrow(InvalidClassificationError);
  });
});
