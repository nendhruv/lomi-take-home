import { evidenceAppearsIn } from "./evidence.js";
import type { FieldType } from "./fields.js";
import { sameValue } from "./normalize.js";

/**
 * Re-extraction carry-over.
 *
 * "Unchanged" is decided per field, independently of where text moved in the document:
 *   1. the base value had a review, and had evidence;
 *   2. the base evidence quote still appears (whitespace-insensitively) in the NEW version's text;
 *   3. the new extraction found a value, and it equals the base value after normalization.
 * All three → the review is carried over. Anything else → pending, linked to the previous value
 * so the reviewer sees what it was and how it was reviewed. Doubt always resolves to pending.
 */

export interface BaseReview {
  id: string;
  action: "approve" | "correct";
  correctedValue: string | null;
  note: string | null;
}

export interface BaseValue {
  id: string;
  field: string;
  fieldType: FieldType;
  value: string | null;
  evidence: string | null;
  review: BaseReview | null;
}

export interface NewValue {
  field: string;
  fieldType: FieldType;
  value: string | null;
}

export type CarryOverReason =
  | "no_previous_value"
  | "previous_not_reviewed"
  | "previous_was_gap"
  | "now_a_gap"
  | "evidence_changed"
  | "value_changed"
  | "unchanged";

export interface CarryOverDecision {
  field: string;
  previousValueId: string | null;
  /** Review to copy onto the new value; null → the new value is pending. */
  carry: BaseReview | null;
  reason: CarryOverReason;
}

export function decideCarryOver(newText: string, newValues: NewValue[], base: BaseValue[]): CarryOverDecision[] {
  const byField = new Map(base.map((b) => [b.field, b]));
  return newValues.map((nv): CarryOverDecision => {
    const prev = byField.get(nv.field);
    if (!prev) return { field: nv.field, previousValueId: null, carry: null, reason: "no_previous_value" };
    const pending = (reason: CarryOverReason): CarryOverDecision => ({ field: nv.field, previousValueId: prev.id, carry: null, reason });
    if (!prev.review) return pending("previous_not_reviewed");
    if (prev.evidence === null || prev.value === null) return pending("previous_was_gap");
    if (nv.value === null) return pending("now_a_gap");
    if (!evidenceAppearsIn(newText, prev.evidence)) return pending("evidence_changed");
    if (!sameValue(nv.fieldType, prev.value, nv.value)) return pending("value_changed");
    return { field: nv.field, previousValueId: prev.id, carry: prev.review, reason: "unchanged" };
  });
}
