export interface Range {
  id: string;
  start: number;
  end: number;
}

export type Segment = { text: string; ids: string[] };

/**
 * Splits text into segments so overlapping evidence ranges still render: each segment lists every
 * range covering it. Invalid ranges (outside the text) are ignored.
 */
export function segmentText(text: string, ranges: Range[]): Segment[] {
  const valid = ranges.filter((r) => r.start >= 0 && r.end <= text.length && r.start < r.end);
  const cuts = new Set<number>([0, text.length]);
  for (const r of valid) {
    cuts.add(r.start);
    cuts.add(r.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b] = [points[i]!, points[i + 1]!];
    const ids = valid.filter((r) => r.start <= a && r.end >= b).map((r) => r.id);
    const prev = out[out.length - 1];
    if (prev && prev.ids.length === 0 && ids.length === 0) prev.text += text.slice(a, b);
    else out.push({ text: text.slice(a, b), ids });
  }
  return out;
}
