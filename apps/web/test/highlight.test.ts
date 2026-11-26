import { describe, expect, it } from "vitest";
import { segmentText } from "../src/lib/highlight.js";

describe("segmentText", () => {
  it("marks ranges and keeps all text", () => {
    const text = "Issue Date: 2025-09-14\nDue Date: 2025-10-14";
    const segs = segmentText(text, [{ id: "a", start: 0, end: 22 }]);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs[0]).toEqual({ text: "Issue Date: 2025-09-14", ids: ["a"] });
  });

  it("handles overlapping and invalid ranges", () => {
    const segs = segmentText("abcdef", [
      { id: "x", start: 0, end: 4 },
      { id: "y", start: 2, end: 6 },
      { id: "bad", start: 3, end: 99 },
    ]);
    expect(segs).toEqual([
      { text: "ab", ids: ["x"] },
      { text: "cd", ids: ["x", "y"] },
      { text: "ef", ids: ["y"] },
    ]);
  });
});
