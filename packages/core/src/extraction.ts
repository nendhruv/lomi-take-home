import { z } from "zod";
import { fieldsFor, type DocumentType, type FieldSpec, type FieldType } from "./fields.js";
import { findEvidence } from "./evidence.js";
import { normalizeValue } from "./normalize.js";

/** A value ready to be stored: either a validated value with evidence, or a gap with a reason. */
export interface ValueDraft {
  field: string;
  fieldType: FieldType;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
}

const TYPE_FORMAT: Record<FieldType, string> = {
  string: "the text as written in the document",
  date: "ISO date YYYY-MM-DD",
  money: 'decimal number without currency symbol or thousands separators, e.g. "1234.50"',
  number: 'plain number, e.g. "12"',
  percent: 'number of percentage points without the % sign, e.g. "4.5" for 4.5%',
};

export const PROMPT_VERSION = "v1";

export function buildExtractionPrompt(type: DocumentType, text: string): { system: string; user: string } {
  const fieldLines = fieldsFor(type)
    .map((f) => `- ${f.field} (${f.type}): format as ${TYPE_FORMAT[f.type]}`)
    .join("\n");

  const system = [
    "You extract structured values from business documents for a human review queue.",
    "Rules:",
    "1. Return exactly one entry per requested field.",
    "2. `evidence` must be copied character-for-character from the document text: the shortest passage (usually one line) that states the value. Do not paraphrase, reformat, fix typos or join text from different places.",
    "3. Only extract values the document states explicitly. Never compute, infer or guess (e.g. do not derive a date from payment terms, do not add up amounts).",
    "4. If a field is not stated, set value and evidence to null and explain why in gap_reason.",
    "5. When a field is found, gap_reason is null.",
  ].join("\n");

  const user = [
    `Document type: ${type}`,
    "Fields to extract:",
    fieldLines,
    "",
    "<document>",
    text,
    "</document>",
  ].join("\n");

  return { system, user };
}

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };

/** JSON schema for Anthropic structured outputs (output_config.format). */
export function extractionJsonSchema(type: DocumentType) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "value", "evidence", "gap_reason"],
          properties: {
            field: { type: "string", enum: fieldsFor(type).map((f) => f.field) },
            value: nullableString,
            evidence: nullableString,
            gap_reason: nullableString,
          },
        },
      },
    },
  } as const;
}

const llmOutputSchema = z.object({
  fields: z.array(
    z.object({
      field: z.string(),
      value: z.string().nullable(),
      evidence: z.string().nullable(),
      gap_reason: z.string().nullable(),
    }),
  ),
});
export type LlmExtractionOutput = z.infer<typeof llmOutputSchema>;

export class InvalidLlmOutputError extends Error {}

export function parseLlmOutput(raw: unknown): LlmExtractionOutput {
  const parsed = llmOutputSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidLlmOutputError(`LLM output did not match schema: ${parsed.error.message}`);
  return parsed.data;
}

function gap(spec: FieldSpec, reason: string): ValueDraft {
  return { field: spec.field, fieldType: spec.type, value: null, evidence: null, evidenceStart: null, evidenceEnd: null, gapReason: reason };
}

function truncate(s: string, n = 120): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Numbers that appear in a passage, normalized like values of `type`. */
function numbersIn(passage: string, type: FieldType): Set<string> {
  const out = new Set<string>();
  for (const m of passage.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)) {
    const r = normalizeValue(type, m[0]);
    if (r.ok) out.add(r.value);
  }
  return out;
}

/**
 * Turns raw LLM output into storable drafts, enforcing:
 *  - every expected field present (missing → gap),
 *  - evidence appears in THIS version's text (else → gap, value discarded),
 *  - value normalizes for its type (else → gap),
 *  - numeric values actually occur inside their evidence (else → gap).
 */
export function validateExtraction(type: DocumentType, text: string, output: LlmExtractionOutput): ValueDraft[] {
  return fieldsFor(type).map((spec) => {
    const item = output.fields.find((f) => f.field === spec.field);
    if (!item) return gap(spec, "Model did not return this field.");
    if (item.value === null || !item.value.trim()) {
      return gap(spec, item.gap_reason?.trim() || "Not found in the document.");
    }
    if (!item.evidence || !item.evidence.trim()) {
      return gap(spec, "Model returned a value without an evidence quote.");
    }
    const match = findEvidence(text, item.evidence);
    if (!match) {
      return gap(spec, `Quoted evidence was not found verbatim in the document text: "${truncate(item.evidence)}"`);
    }
    const normalized = normalizeValue(spec.type, item.value);
    if (!normalized.ok) return gap(spec, `Value could not be normalized (${normalized.reason}).`);
    if ((spec.type === "money" || spec.type === "number" || spec.type === "percent") && !numbersIn(match.matchedText, spec.type).has(normalized.value)) {
      return gap(spec, `Value ${normalized.value} does not appear in its evidence: "${truncate(match.matchedText)}"`);
    }
    return {
      field: spec.field,
      fieldType: spec.type,
      value: normalized.value,
      evidence: match.matchedText,
      evidenceStart: match.start,
      evidenceEnd: match.end,
      gapReason: null,
    };
  });
}
