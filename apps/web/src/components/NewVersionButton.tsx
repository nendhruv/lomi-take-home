"use client";
import { useState, type ChangeEvent } from "react";
import { api } from "@/lib/api";

/** File picker that uploads a PDF as the next version of an existing document. */
export function NewVersionButton({
  documentId,
  onUploaded,
  variant = "primary",
  label = "Upload new version",
}: {
  documentId: string;
  onUploaded: () => void;
  variant?: "primary" | "secondary" | "small";
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      await api.addVersion(documentId, form);
      onUploaded();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="new-version">
      <label className={`button ${variant} ${busy ? "disabled" : ""}`}>
        {busy ? "Uploading…" : label}
        <input type="file" accept="application/pdf,.pdf" hidden onChange={onChange} disabled={busy} />
      </label>
      {error && <span className="error small"> {error}</span>}
    </span>
  );
}
