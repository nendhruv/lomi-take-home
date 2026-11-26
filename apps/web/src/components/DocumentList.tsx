"use client";
import Link from "next/link";
import { api } from "@/lib/api";
import { isBusy } from "@/lib/format";
import { usePolling } from "@/lib/usePolling";
import { ProgressBar } from "./ProgressBar";
import { TypeLabel } from "./DocumentType";
import { StatusBadge } from "./StatusBadge";
import { NewVersionButton } from "./NewVersionButton";
import { UploadForm } from "./UploadForm";

export function DocumentList() {
  const { data: docs, error, refresh } = usePolling(api.listDocuments, (d) => d.some((x) => isBusy(x.status)));

  async function retry(id: string) {
    await api.retry(id).catch(() => {});
    await refresh();
  }

  const needsReview = docs?.reduce((n, d) => n + d.progress.pending, 0) ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          {docs && (
            <p className="muted">
              {needsReview > 0 ? `${needsReview} values waiting for review` : "Nothing waiting for review"}
            </p>
          )}
        </div>
        <UploadForm onUploaded={() => void refresh()} />
      </div>
      {error && <p className="error">Could not load documents: {error}</p>}
      {!docs && !error && <p className="muted">Loading…</p>}
      {docs && docs.length === 0 && <p className="muted">No documents yet. Upload a PDF to start.</p>}
      {docs && docs.length > 0 && (
        <table className="doc-table">
          <thead>
            <tr>
              <th>Document</th>
              <th>Version</th>
              <th>Status</th>
              <th>Review progress</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id} className={d.progress.pending > 0 ? "attention" : undefined}>
                <td>
                  <Link href={`/documents/${d.id}`}>{d.title}</Link>
                  <div>
                    <TypeLabel doc={d} />
                  </div>
                </td>
                <td>v{d.currentVersion?.versionNumber ?? "—"}</td>
                <td>
                  <StatusBadge status={d.status} />
                  {d.status === "failed" && !d.needsType && (
                    <button className="link" onClick={() => void retry(d.id)} title={d.currentVersion?.lastError ?? undefined}>
                      Retry
                    </button>
                  )}
                </td>
                <td>
                  <ProgressBar progress={d.progress} />
                </td>
                <td className="row-actions">
                  <NewVersionButton documentId={d.id} onUploaded={() => void refresh()} variant="small" label="New version" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
