import type { FieldType, ReviewStatus, VersionStatus } from "@lomi/core";

export function humanizeField(field: string): string {
  const s = field.replace(/_/g, " ").replace(/\b1br\b/i, "1BR");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatValue(type: FieldType, value: string | null): string {
  if (value === null) return "—";
  switch (type) {
    case "money": {
      const n = Number(value);
      return Number.isFinite(n) ? n.toLocaleString("en-US", { style: "currency", currency: "USD" }) : value;
    }
    case "percent":
      return `${value}%`;
    default:
      return value;
  }
}

export const STATUS_LABEL: Record<VersionStatus, string> = {
  queued: "Queued",
  extracting: "Extracting…",
  extracted: "Extracted",
  failed: "Failed",
  superseded: "Superseded",
};

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  pending: "Needs review",
  approved: "Approved",
  corrected: "Corrected",
  carried_over: "Carried over",
};

export const isBusy = (s: VersionStatus | null | undefined) => s === "queued" || s === "extracting";
