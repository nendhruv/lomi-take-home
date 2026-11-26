"use client";
import { useMemo } from "react";
import type { ValueView } from "@lomi/core";
import { segmentText } from "@/lib/highlight";

/** The version's parsed text with every evidence passage highlighted; click a mark to select its value. */
export function DocumentText({
  text,
  values,
  selected,
  onSelect,
}: {
  text: string;
  values: ValueView[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const byId = useMemo(() => new Map(values.map((v) => [v.id, v])), [values]);
  const segments = useMemo(
    () =>
      segmentText(
        text,
        values.flatMap((v) => (v.evidenceStart !== null && v.evidenceEnd !== null ? [{ id: v.id, start: v.evidenceStart, end: v.evidenceEnd }] : [])),
      ),
    [text, values],
  );
  const anchored = new Set<string>();

  return (
    <pre className="text">
      {segments.map((s, i) => {
        if (s.ids.length === 0) return <span key={i}>{s.text}</span>;
        const id = s.ids.includes(selected ?? "") ? selected! : s.ids[0]!;
        const v = byId.get(id)!;
        // The first segment of each value gets the DOM id used for scroll-into-view.
        const anchorId = s.ids.find((x) => !anchored.has(x));
        if (anchorId) anchored.add(anchorId);
        return (
          <mark
            key={i}
            id={anchorId ? `ev-${anchorId}` : undefined}
            className={`ev status-${v.reviewStatus} ${s.ids.includes(selected ?? "") ? "active" : ""}`}
            title={s.ids.map((x) => byId.get(x)?.field).join(", ")}
            onClick={() => onSelect(id)}
          >
            {s.text}
          </mark>
        );
      })}
    </pre>
  );
}
