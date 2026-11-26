"use client";
import { useState, type FormEvent } from "react";
import type { DocumentDetail, ReviewView, ValueView } from "@lomi/core";
import { api } from "@/lib/api";
import { formatValue, humanizeField, REVIEW_LABEL } from "@/lib/format";
import { ReviewBadge } from "./StatusBadge";

function describeReview(r: ReviewView | null, fieldType: ValueView["fieldType"]): string {
  if (!r) return "not reviewed";
  if (r.action === "approve") return `approved${r.note ? ` — “${r.note}”` : ""}`;
  return `corrected to ${formatValue(fieldType, r.correctedValue)}${r.note ? ` — “${r.note}”` : ""}`;
}

interface Props {
  value: ValueView;
  reviewable: boolean;
  selected: boolean;
  onSelect: () => void;
  onReviewed: (doc: DocumentDetail) => void;
}

export function ValueCard({ value: v, reviewable, selected, onSelect, onReviewed }: Props) {
  const [mode, setMode] = useState<"idle" | "correct">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isGap = v.value === null;
  const corrected = v.review?.action === "correct";

  async function submit(body: Parameters<typeof api.review>[1]) {
    setBusy(true);
    setError(null);
    try {
      onReviewed(await api.review(v.id, body));
      setMode("idle");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function onCorrect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const note = String(fd.get("note") ?? "").trim();
    void submit({ action: "correct", value: String(fd.get("value") ?? ""), ...(note ? { note } : {}) });
  }

  return (
    <article
      className={`value-card status-${v.reviewStatus} ${isGap ? "gap" : ""} ${selected ? "selected" : ""}`}
      onClick={onSelect}
    >
      <header>
        <h3>{humanizeField(v.field)}</h3>
        <ReviewBadge status={v.reviewStatus} />
      </header>

      <div className="value-line">
        {isGap && !corrected ? (
          <span className="gap-label">Not extracted</span>
        ) : (
          <span className="value">{formatValue(v.fieldType, v.effectiveValue)}</span>
        )}
        {corrected && (
          <span className="muted small">
            {" "}
            (extracted: <s>{formatValue(v.fieldType, v.value)}</s>)
          </span>
        )}
      </div>

      {isGap && <p className="gap-reason">⚠ {v.gapReason}</p>}
      {v.evidence && (
        <blockquote className="evidence" title="Source passage — click to locate in the document">
          {v.evidence}
        </blockquote>
      )}
      {v.review?.note && v.reviewStatus !== "carried_over" && <p className="note">Note: {v.review.note}</p>}

      {v.previous && v.reviewStatus === "pending" && (
        <div className="previous">
          <strong>{v.changedFromPrevious ? "Changed" : "Source passage changed"} since v{v.previous.versionNumber}</strong>
          <div>
            Was <span className="value-old">{formatValue(v.fieldType, v.previous.value)}</span> —{" "}
            {describeReview(v.previous.review, v.fieldType)}
          </div>
          {v.previous.evidence && <blockquote className="evidence old">{v.previous.evidence}</blockquote>}
        </div>
      )}
      {v.reviewStatus === "carried_over" && v.previous && (
        <p className="carried muted small">
          Unchanged since v{v.previous.versionNumber}; review carried over ({describeReview(v.review, v.fieldType)}).
        </p>
      )}

      {reviewable && (
        <footer onClick={(e) => e.stopPropagation()}>
          {mode === "idle" ? (
            <>
              <button disabled={busy} onClick={() => void submit({ action: "approve" })} className="approve">
                {isGap ? "Confirm not in document" : v.reviewStatus === "pending" ? "Approve" : "Approve again"}
              </button>
              <button disabled={busy} className="secondary" onClick={() => setMode("correct")}>
                {isGap ? "Enter value" : "Correct"}
              </button>
              {v.reviewStatus !== "pending" && <span className="muted small">{REVIEW_LABEL[v.reviewStatus]}</span>}
            </>
          ) : (
            <form className="correct-form" onSubmit={onCorrect}>
              <input name="value" required autoFocus placeholder={`Correct ${v.fieldType}`} defaultValue={v.effectiveValue ?? ""} />
              <input name="note" placeholder="Note (optional)" />
              <button type="submit" disabled={busy}>
                Save correction
              </button>
              <button type="button" className="secondary" onClick={() => setMode("idle")}>
                Cancel
              </button>
            </form>
          )}
          {error && <p className="error small">{error}</p>}
        </footer>
      )}
    </article>
  );
}
