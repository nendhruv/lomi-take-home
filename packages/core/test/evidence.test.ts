import { describe, expect, it } from "vitest";
import { findEvidence } from "../src/evidence.js";

describe("findEvidence", () => {
  const text = "Subtotal:      $4,815.00\nTotal Due:\t $5,230.29\nThanks";

  it("finds exact substrings with offsets into the original text", () => {
    const m = findEvidence(text, "$4,815.00");
    expect(m).toMatchObject({ mode: "exact", matchedText: "$4,815.00" });
    expect(text.slice(m!.start, m!.end)).toBe("$4,815.00");
  });

  it("tolerates whitespace differences only, mapping back to original offsets", () => {
    const m = findEvidence(text, "Total Due: $5,230.29");
    expect(m?.mode).toBe("whitespace");
    expect(text.slice(m!.start, m!.end)).toBe("Total Due:\t $5,230.29");
  });

  it("matches across a line break", () => {
    expect(findEvidence(text, "$4,815.00 Total Due:")).not.toBeNull();
  });

  it("rejects paraphrases, case changes and altered punctuation", () => {
    expect(findEvidence(text, "Total due: $5,230.29")).toBeNull();
    expect(findEvidence(text, "Total Due: $5230.29")).toBeNull();
    expect(findEvidence(text, "Amount due $5,230.29")).toBeNull();
  });

  it("rejects empty quotes", () => {
    expect(findEvidence(text, "   ")).toBeNull();
  });
});
