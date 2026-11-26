import type { FieldType } from "./fields.js";
import { collapseWhitespace } from "./evidence.js";

/**
 * Canonical string forms, so values compare reliably across versions and render consistently:
 *   money   → "5230.29"      (2 decimals, no symbol/commas)
 *   number  → "12" / "12.5"
 *   percent → "6.2"           (percentage points, no % sign)
 *   date    → "2025-10-14"    (ISO, calendar-validated)
 *   string  → whitespace-collapsed, trimmed
 */
export type NormalizeResult = { ok: true; value: string } | { ok: false; reason: string };

function parseDecimal(raw: string): number | null {
  const cleaned = raw.replace(/[\s,]/g, "").replace(/^(USD|US\$|\$)/i, "").replace(/(USD)$/i, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function trimNumber(n: number): string {
  return String(Number(n.toFixed(6)));
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function isoDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  // "September 14, 2025" / "Sep 14 2025"
  m = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.findIndex((name) => name.startsWith(m![1]!.toLowerCase()) && m![1]!.length >= 3);
    if (month !== -1) return isoDate(Number(m[3]), month + 1, Number(m[2]));
  }
  // "14 September 2025"
  m = /^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.findIndex((name) => name.startsWith(m![2]!.toLowerCase()) && m![2]!.length >= 3);
    if (month !== -1) return isoDate(Number(m[3]), month + 1, Number(m[1]));
  }
  return null;
}

export function normalizeValue(type: FieldType, raw: string): NormalizeResult {
  const value = raw.trim();
  if (!value) return { ok: false, reason: "empty value" };
  switch (type) {
    case "string": {
      return { ok: true, value: collapseWhitespace(value) };
    }
    case "money": {
      const n = parseDecimal(value);
      return n === null ? { ok: false, reason: `not a money amount: "${raw}"` } : { ok: true, value: n.toFixed(2) };
    }
    case "number": {
      const n = parseDecimal(value);
      return n === null ? { ok: false, reason: `not a number: "${raw}"` } : { ok: true, value: trimNumber(n) };
    }
    case "percent": {
      const n = parseDecimal(value.replace(/%$/, "").replace(/\s*percent$/i, ""));
      return n === null ? { ok: false, reason: `not a percentage: "${raw}"` } : { ok: true, value: trimNumber(n) };
    }
    case "date": {
      const iso = parseDate(value);
      return iso === null ? { ok: false, reason: `not a valid date: "${raw}"` } : { ok: true, value: iso };
    }
  }
}

/** Equality of two already-normalized values. Strings compare case-insensitively. */
export function sameValue(type: FieldType, a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  if (type === "string") return a.toLocaleLowerCase() === b.toLocaleLowerCase();
  return a === b;
}
