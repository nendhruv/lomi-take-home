/**
 * Content similarity between two documents' parsed text, used to suggest "this upload looks like a
 * new version of X". Dice coefficient over the multiset of normalized non-empty lines: robust to
 * lines moving around, sensitive to lines actually changing. 1 = identical text, 0 = nothing shared.
 *
 * Only a suggestion: two different invoices from the same vendor share headers and footers, so a
 * human confirms before anything is attached to an existing document.
 */
import { collapseWhitespace } from "./evidence.js";

function lineCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const raw of text.split(/\r?\n/)) {
    const line = collapseWhitespace(raw).toLowerCase();
    if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

export function textSimilarity(a: string, b: string): number {
  const ca = lineCounts(a);
  const cb = lineCounts(b);
  let total = 0;
  let shared = 0;
  for (const n of ca.values()) total += n;
  for (const n of cb.values()) total += n;
  if (total === 0) return 0;
  for (const [line, n] of ca) shared += Math.min(n, cb.get(line) ?? 0);
  return (2 * shared) / total;
}

/** Above this, the upload form asks whether the PDF is a new version of the matched document. */
export const VERSION_MATCH_THRESHOLD = 0.6;
