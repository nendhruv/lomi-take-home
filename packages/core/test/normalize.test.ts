import { describe, expect, it } from "vitest";
import { normalizeValue, sameValue } from "../src/normalize.js";

const ok = (value: string) => ({ ok: true, value });

describe("normalizeValue", () => {
  it.each([
    ["money", "$5,230.29", "5230.29"],
    ["money", "5230.3", "5230.30"],
    ["money", "USD 1,000", "1000.00"],
    ["number", "12", "12"],
    ["number", "12.50", "12.5"],
    ["percent", "4.5%", "4.5"],
    ["percent", "6.20", "6.2"],
    ["date", "2025-10-14", "2025-10-14"],
    ["date", "September 14, 2025", "2025-09-14"],
    ["date", "14 Sep 2025", "2025-09-14"],
    ["string", "  Meridian   Office ", "Meridian Office"],
  ] as const)("%s %s → %s", (type, raw, expected) => {
    expect(normalizeValue(type, raw)).toEqual(ok(expected));
  });

  it.each([
    ["money", "five dollars"],
    ["date", "2025-02-30"],
    ["date", "next Tuesday"],
    ["percent", "n/a"],
    ["string", "   "],
  ] as const)("rejects %s %s", (type, raw) => {
    expect(normalizeValue(type, raw).ok).toBe(false);
  });
});

describe("sameValue", () => {
  it("compares strings case-insensitively and others exactly", () => {
    expect(sameValue("string", "MERIDIAN", "Meridian")).toBe(true);
    expect(sameValue("money", "5230.29", "5230.30")).toBe(false);
    expect(sameValue("money", null, null)).toBe(false);
  });
});
