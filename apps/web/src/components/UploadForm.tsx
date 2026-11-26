"use client";
import { useState, type FormEvent } from "react";
import { DOCUMENT_TYPES } from "@lomi/core";
import { api } from "@/lib/api";

export function UploadForm({ onUploaded }: { onUploaded: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError(null);
    try {
      await api.createDocument(new FormData(form));
      form.reset();
      onUploaded();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="upload" onSubmit={submit}>
      <select name="type" required defaultValue="">
        <option value="" disabled>
          Document type…
        </option>
        {DOCUMENT_TYPES.map((t) => (
          <option key={t} value={t}>
            {t.replace("_", " ")}
          </option>
        ))}
      </select>
      <input name="title" placeholder="Title (optional)" />
      <input name="file" type="file" accept="application/pdf,.pdf" required />
      <button type="submit" disabled={busy}>
        {busy ? "Uploading…" : "Upload PDF"}
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
