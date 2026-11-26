/**
 * Evidence validation — the hallucination defense.
 *
 * A quote is accepted only if it appears in the parsed text of the version being extracted:
 * first as an exact substring, then with every whitespace run collapsed to a single space
 * (PDF text extraction emits layout spacing/newlines the model can't reproduce byte-for-byte).
 * Characters, case and punctuation must always match exactly. Offsets refer to the ORIGINAL text.
 */

export interface EvidenceMatch {
  start: number;
  end: number;
  /** The exact slice of the original text, which may differ from the quote only in whitespace. */
  matchedText: string;
  mode: "exact" | "whitespace";
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Collapsed text plus a map from each collapsed index to its index in the original string. */
function collapseWithMap(text: string): { collapsed: string; map: number[] } {
  let collapsed = "";
  const map: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (!inSpace && collapsed.length > 0) {
        collapsed += " ";
        map.push(i);
      }
      inSpace = true;
    } else {
      collapsed += ch;
      map.push(i);
      inSpace = false;
    }
  }
  return { collapsed, map };
}

export function findEvidence(text: string, quote: string): EvidenceMatch | null {
  if (!quote || !quote.trim()) return null;

  const exact = text.indexOf(quote);
  if (exact !== -1) {
    return { start: exact, end: exact + quote.length, matchedText: quote, mode: "exact" };
  }

  const needle = collapseWhitespace(quote);
  if (!needle) return null;
  const { collapsed, map } = collapseWithMap(text);
  const idx = collapsed.indexOf(needle);
  if (idx === -1) return null;
  const start = map[idx]!;
  const end = map[idx + needle.length - 1]! + 1;
  return { start, end, matchedText: text.slice(start, end), mode: "whitespace" };
}

/** Whether `quote` still appears (whitespace-insensitively) anywhere in `text`. */
export function evidenceAppearsIn(text: string, quote: string): boolean {
  return findEvidence(text, quote) !== null;
}
