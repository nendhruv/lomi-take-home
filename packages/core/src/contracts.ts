/** API contract shared by api (producer) and web (consumer). */
import { z } from "zod";
import { DOCUMENT_TYPES, type FieldType } from "./fields.js";

export const VERSION_STATUSES = ["queued", "extracting", "extracted", "failed", "superseded"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const REVIEW_STATUSES = ["pending", "approved", "corrected", "carried_over"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(2000).optional() }),
  z.object({
    action: z.literal("correct"),
    value: z.string().trim().min(1, "a corrected value is required").max(2000),
    note: z.string().trim().max(2000).optional(),
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const setTypeRequestSchema = z.object({
  type: z.string().refine((t) => (DOCUMENT_TYPES as string[]).includes(t), { message: "unknown document type" }),
});

export interface ReviewView {
  id: string;
  action: "approve" | "correct";
  correctedValue: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
  createdAt: string;
}

export interface PreviousValueView {
  id: string;
  versionNumber: number;
  value: string | null;
  evidence: string | null;
  gapReason: string | null;
  reviewStatus: ReviewStatus;
  review: ReviewView | null;
}

export interface ValueView {
  id: string;
  field: string;
  fieldType: FieldType;
  /** As extracted by the LLM (null = gap). Never overwritten by corrections. */
  value: string | null;
  /** corrected value if the current review is a correction, otherwise `value`. */
  effectiveValue: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
  reviewStatus: ReviewStatus;
  review: ReviewView | null;
  previous: PreviousValueView | null;
  /** True when this version's value differs from the previous version's (re-extraction). */
  changedFromPrevious: boolean;
}

export interface Progress {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carried_over: number;
}

export interface VersionSummary {
  id: string;
  versionNumber: number;
  status: VersionStatus;
  fileName: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  extractedAt: string | null;
}

export interface DocumentSummary {
  id: string;
  /** null until known (uploader chose none and detection hasn't finished or couldn't decide). */
  type: string | null;
  typeSource: "user" | "llm" | null;
  /** Detection couldn't decide: the reviewer must pick a type before extraction can run. */
  needsType: boolean;
  title: string;
  status: VersionStatus | null;
  currentVersion: VersionSummary | null;
  progress: Progress;
  updatedAt: string;
}

export interface DocumentDetail extends DocumentSummary {
  /** The version shown (current unless a specific version was requested). */
  version: VersionSummary | null;
  isCurrentVersion: boolean;
  versions: VersionSummary[];
  parsedText: string | null;
  values: ValueView[];
}

export interface DocumentMatch {
  id: string;
  title: string;
  type: string | null;
  versionNumber: number;
  /** 0..1 share of lines in common with the document's current version. */
  similarity: number;
  identical: boolean;
}
