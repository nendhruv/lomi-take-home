/**
 * Document type detection, used only when the uploader didn't choose a type. Pure: prompt, schema,
 * parsing and the confidence rule. A type the uploader chose is never second-guessed.
 */
import { z } from "zod";
import { DOCUMENT_FIELDS, DOCUMENT_TYPES, type DocumentType } from "./fields.js";

export const CLASSIFICATION_CONFIDENCE = ["high", "medium", "low"] as const;

/** The start of a document identifies its type; no need to send all of it. */
const MAX_CLASSIFY_CHARS = 6_000;

export function buildClassificationPrompt(text: string): { system: string; user: string } {
  const typeLines = DOCUMENT_TYPES.map(
    (t) => `- ${t}: documents with fields like ${DOCUMENT_FIELDS[t].map((f) => f.field).join(", ")}`,
  ).join("\n");
  const system = [
    "You classify business documents into one of a fixed set of types.",
    'Answer "unknown" when the document is none of the listed types, and use confidence "low" when unsure.',
    "Give a one-sentence reason that names what the document appears to be.",
  ].join("\n");
  const user = [
    "Possible types:",
    typeLines,
    "",
    "<document>",
    text.slice(0, MAX_CLASSIFY_CHARS),
    "</document>",
  ].join("\n");
  return { system, user };
}

export function classificationJsonSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["type", "confidence", "reason"],
    properties: {
      type: { type: "string", enum: [...DOCUMENT_TYPES, "unknown"] },
      confidence: { type: "string", enum: [...CLASSIFICATION_CONFIDENCE] },
      reason: { type: "string" },
    },
  } as const;
}

const classificationSchema = z.object({
  type: z.string(),
  confidence: z.enum(CLASSIFICATION_CONFIDENCE),
  reason: z.string(),
});
export type Classification = z.infer<typeof classificationSchema>;

export class InvalidClassificationError extends Error {}

export function parseClassification(raw: unknown): Classification {
  const parsed = classificationSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidClassificationError(`Classification did not match schema: ${parsed.error.message}`);
  return parsed.data;
}

/** The detected type, or null when the reviewer must choose (unknown type or low confidence). */
export function confidentType(c: Classification): DocumentType | null {
  if (c.confidence === "low") return null;
  return (DOCUMENT_TYPES as string[]).includes(c.type) ? (c.type as DocumentType) : null;
}
