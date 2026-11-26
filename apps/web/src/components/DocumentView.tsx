"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { DocumentDetail, ValueView } from "@lomi/core";
import { api } from "@/lib/api";
import { isBusy } from "@/lib/format";
import { usePolling } from "@/lib/usePolling";
import { DocumentText } from "./DocumentText";
import { TypeLabel, TypePicker } from "./DocumentType";
import { NewVersionButton } from "./NewVersionButton";
import { ProgressBar } from "./ProgressBar";
import { StatusBadge } from "./StatusBadge";
import { ValueCard } from "./ValueCard";

/** Pending first (changed values first among them, then gaps), then everything already reviewed. */
function attentionRank(v: ValueView): number {
  if (v.reviewStatus === "pending") {
    if (v.previous) return 0;
    if (v.value === null) return 2;
    return 1;
  }
  return 3;
}

export function DocumentView({ id, versionNumber }: { id: string; versionNumber?: number }) {
  const router = useRouter();
  const { data: doc, setData, error, refresh } = usePolling<DocumentDetail>(
    () => api.getDocument(id, versionNumber),
    (d) => isBusy(d.status) || isBusy(d.version?.status),
  );
  const [selected, setSelected] = useState<string | null>(null);

  const values = useMemo(
    () => [...(doc?.values ?? [])].sort((a, b) => attentionRank(a) - attentionRank(b)),
    [doc?.values],
  );

  if (error && !doc) return <div className="page"><p className="error">{error}</p></div>;
  if (!doc) return <div className="page"><p className="muted">Loading…</p></div>;

  const shownStatus = doc.version?.status ?? null;
  const reviewable = doc.isCurrentVersion && shownStatus === "extracted";
  const pending = values.filter((v) => v.reviewStatus === "pending");
  const changed = pending.filter((v) => v.previous).length;
  const gaps = values.filter((v) => v.value === null).length;
  const carried = values.filter((v) => v.reviewStatus === "carried_over").length;

  return (
    <div className="page">
      <div className="crumbs">
        <Link href="/">← Documents</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{doc.title}</h1>
          <div className="meta">
            <TypeLabel doc={doc} />
            {doc.type && doc.isCurrentVersion && !isBusy(doc.status) && (
              <TypePicker doc={doc} onChanged={setData} label="Re-extract as {type}" />
            )}
            <span>
              Version{" "}
              <select
                value={doc.version?.versionNumber ?? ""}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  router.push(n === doc.currentVersion?.versionNumber ? `/documents/${id}` : `/documents/${id}?v=${n}`);
                }}
              >
                {doc.versions.map((v) => (
                  <option key={v.id} value={v.versionNumber}>
                    v{v.versionNumber} · {v.status}
                    {v.id === doc.currentVersion?.id ? " (current)" : ""}
                  </option>
                ))}
              </select>
            </span>
            <StatusBadge status={shownStatus} />
          </div>
        </div>
        <NewVersionButton
          documentId={id}
          onUploaded={() => {
            if (versionNumber) router.push(`/documents/${id}`);
            void refresh();
          }}
        />
      </div>

      {!doc.isCurrentVersion && doc.version && (
        <div className="banner info">
          You are viewing v{doc.version.versionNumber}, an older version (read-only).{" "}
          <Link href={`/documents/${id}`}>Go to current v{doc.currentVersion?.versionNumber}</Link>
        </div>
      )}
      {isBusy(shownStatus) && (
        <div className="banner busy">
          <span className="spinner" /> {shownStatus === "queued" ? "Waiting for a worker…" : "Extracting values with the LLM…"} This page updates
          automatically.
          {doc.version?.lastError && <div className="muted small">Previous attempt: {doc.version.lastError}</div>}
        </div>
      )}
      {doc.needsType && doc.isCurrentVersion && (
        <div className="banner needs-type">
          <div>
            <strong>Which kind of document is this?</strong> No type was chosen at upload and the LLM couldn&apos;t tell
            {doc.version?.lastError ? ` (${doc.version.lastError.replace(/^Couldn't determine the document type: /, "")})` : ""}.
          </div>
          <TypePicker doc={doc} onChanged={setData} label="Extract as {type}" />
        </div>
      )}
      {shownStatus === "failed" && !doc.needsType && (
        <div className="banner error-banner">
          <strong>Extraction failed.</strong> {doc.version?.lastError}
          {doc.isCurrentVersion && (
            <button
              onClick={async () => {
                setData(await api.retry(id));
              }}
            >
              Retry extraction
            </button>
          )}
        </div>
      )}
      {shownStatus === "superseded" && (
        <div className="banner info">A newer version arrived before this one finished extracting. Kept for history only.</div>
      )}

      {values.length > 0 && (
        <div className="attention-bar">
          {doc.isCurrentVersion ? (
            pending.length > 0 ? (
              <strong>
                {pending.length} value{pending.length === 1 ? "" : "s"} need{pending.length === 1 ? "s" : ""} your review
                {changed > 0 && ` · ${changed} changed since the previous version`}
              </strong>
            ) : (
              <strong className="done">All values reviewed ✓</strong>
            )
          ) : null}
          <span className="muted">
            {gaps > 0 && `${gaps} gap${gaps === 1 ? "" : "s"} · `}
            {carried > 0 && `${carried} carried over · `}
            {values.length} fields
          </span>
          {doc.isCurrentVersion && <ProgressBar progress={doc.progress} />}
        </div>
      )}

      <div className="review-layout">
        <section className="values">
          {values.map((v) => (
            <ValueCard
              key={v.id}
              value={v}
              reviewable={reviewable}
              selected={selected === v.id}
              onSelect={() => {
                setSelected(v.id);
                document.getElementById(`ev-${v.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              onReviewed={setData}
            />
          ))}
          {values.length === 0 && !isBusy(shownStatus) && <p className="muted">No values extracted for this version.</p>}
        </section>
        <section className="doc-text">
          <h2>Document text (v{doc.version?.versionNumber})</h2>
          {doc.parsedText ? (
            <DocumentText text={doc.parsedText} values={values} selected={selected} onSelect={setSelected} />
          ) : (
            <p className="muted">Text appears once the PDF has been parsed.</p>
          )}
        </section>
      </div>
    </div>
  );
}
